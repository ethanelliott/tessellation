import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const FIXTURE = fileURLToPath(
  new URL('./test-support/processes.ts', import.meta.url),
);

let running: ChildProcess | undefined;

afterEach(() => {
  running?.kill('SIGKILL');
});

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  await once(server, 'close');
  return typeof address === 'object' && address !== null ? address.port : 0;
}

async function get(url: string): Promise<{ status: number; body: string }> {
  try {
    const response = await fetch(url, { headers: { connection: 'close' } });
    return { status: response.status, body: await response.text() };
  } catch (error) {
    return { status: 0, body: String(error) };
  }
}

describe.each(['node', 'uws'])('several processes over %s', (transport) => {
  it('share the port and topics, are replaced, and stop together', async () => {
    const [http, health] = await Promise.all([freePort(), freePort()]);
    const child = spawn(process.execPath, [FIXTURE], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        HTTP_PORT: String(http),
        HEALTH_PORT: String(health),
        HTTP_TRANSPORT: transport,
      },
    });
    running = child;
    const pids = async (): Promise<Set<string>> => {
      const answers = await Promise.all(
        Array.from({ length: 30 }, () => get(`http://127.0.0.1:${http}/pid`)),
      );
      return new Set(
        answers.filter(({ status }) => status === 200).map(({ body }) => body),
      );
    };
    const patient = { timeout: 10_000, interval: 100 };
    await expect.poll(async () => (await pids()).size, patient).toBe(2);
    const before = [...(await pids())];

    const streams = Array.from({ length: 12 }, async () => {
      const response = await fetch(`http://127.0.0.1:${http}/news`);
      return response.text();
    });
    const publishing = setInterval(() => {
      void fetch(`http://127.0.0.1:${http}/news`, { method: 'POST' });
    }, 100);
    const heard = await Promise.all(streams);
    clearInterval(publishing);
    expect(heard.every((text) => text.includes('data: hello'))).toBe(true);

    const metrics = await get(`http://127.0.0.1:${health}/metrics`);
    expect(metrics.body).toContain(
      'process_resident_memory_bytes{process="1"}',
    );
    expect(metrics.body).toContain(
      'process_resident_memory_bytes{process="2"}',
    );

    process.kill(Number(before[0]), 'SIGKILL');
    await expect
      .poll(async () => {
        const now = await pids();
        return now.size === 2 && !now.has(before[0] ?? '');
      }, patient)
      .toBe(true);
    expect((await get(`http://127.0.0.1:${health}/readyz`)).status).toBe(200);

    child.kill('SIGTERM');
    const [code] = (await once(child, 'exit')) as [number | null];
    expect(code).toBe(0);
    expect((await get(`http://127.0.0.1:${http}/pid`)).status).toBe(0);
  }, 30_000);
});
