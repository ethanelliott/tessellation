import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import autocannon from 'autocannon';

const PORT = 3999;
const duration = Number(process.env.BENCH_DURATION ?? 10);
const connections = Number(process.env.BENCH_CONNECTIONS ?? 100);
const workers = Number(process.env.BENCH_WORKERS ?? 4);
const only = process.env.BENCH_ONLY?.split(',');

const servers = [
  { name: 'uWebSockets.js (raw)', file: 'uws-raw.mjs' },
  {
    name: 'tessellation (uws)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'uws' },
  },
  {
    name: 'tessellation (uws, no request id)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'uws', REQUEST_ID: '0' },
    variant: true,
  },
  {
    name: 'tessellation (uws, no security headers)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'uws', SECURITY_HEADERS: '0' },
    variant: true,
  },
  {
    name: 'tessellation (uws, neither)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'uws', REQUEST_ID: '0', SECURITY_HEADERS: '0' },
    variant: true,
  },
  {
    name: 'tessellation (uws, validated)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'uws', VALIDATE: '1' },
  },
  { name: 'node:http (raw)', file: 'node-raw.mjs' },
  {
    name: 'tessellation (node)',
    file: 'tessellation.mjs',
    env: { TRANSPORT: 'node' },
  },
  { name: 'fastify', file: 'fastify.mjs' },
  { name: 'hono (node-server)', file: 'hono.mjs' },
].filter((server) =>
  only === undefined
    ? !server.variant
    : only.some((name) => server.name.includes(name)),
);

async function waitUntilReady() {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/users/1`)).ok) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(50);
  }
  throw new Error('Server did not start.', { cause: lastError });
}

const results = [];
for (const server of servers) {
  const child = spawn(process.execPath, [`servers/${server.file}`], {
    env: { ...process.env, ...server.env, PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  try {
    await waitUntilReady();
    const result = await autocannon({
      url: `http://127.0.0.1:${PORT}/users/42`,
      connections,
      duration,
      workers,
      warmup: { connections, duration: 2 },
    });
    results.push({
      name: server.name,
      rps: Math.round(result.requests.average),
      p99: result.latency.p99,
      errors: result.errors + result.non2xx,
    });
    process.stderr.write(
      `${server.name}: ${Math.round(result.requests.average)} req/s\n`,
    );
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  }
}

const best = Math.max(...results.map((result) => result.rps));
console.log(
  `\nGET /users/:id, ${connections} connections, ${duration}s, ${workers} load threads, Node ${process.version}\n`,
);
console.log('| Server | Requests/s | Relative | p99 latency | Errors |');
console.log('| --- | ---: | ---: | ---: | ---: |');
for (const result of results.sort((a, b) => b.rps - a.rps)) {
  console.log(
    `| ${result.name} | ${result.rps.toLocaleString('en-US')} | ${((result.rps / best) * 100).toFixed(0)}% | ${result.p99} ms | ${result.errors} |`,
  );
}
