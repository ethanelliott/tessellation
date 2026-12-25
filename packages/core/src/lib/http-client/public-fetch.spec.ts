import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it, onTestFinished } from 'vitest';

import { PrivateAddressError } from './public-address.js';
import { publicFetch } from './public-fetch.js';

async function serving(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

const local = publicFetch({ allow: ['127.0.0.1', '::1'] });

describe('publicFetch()', () => {
  it.each([
    'http://127.0.0.1/',
    'http://localhost/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://0.0.0.0/',
    'http://10.0.0.1/',
    'http://100.64.1.1/',
    'http://169.254.169.254/latest/meta-data',
    'http://172.31.0.1/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[64:ff9b::7f00:1]/',
    'http://[2002:7f00:1::]/',
    'http://[fd00::1]/',
    'http://[fe80::1]/',
  ])('refuses %s', async (url) => {
    await expect(publicFetch()(url)).rejects.toBeInstanceOf(
      PrivateAddressError,
    );
  });

  it('refuses other protocols and addresses it cannot read', async () => {
    await expect(publicFetch()('file:///etc/passwd')).rejects.toThrow(
      'Only http and https',
    );
    expect(() => publicFetch({ allow: ['internal'] })).toThrow('10.1.0.0/16');
  });

  it('sends requests and reads replies as fetch() does', async () => {
    const origin = await serving((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        response.setHeader('set-cookie', ['a=1', 'b=2']);
        response.writeHead(request.url === '/empty' ? 204 : 201);
        response.end(
          `${request.method ?? ''} ${String(request.headers['x-test'])} ${Buffer.concat(chunks).toString()}`,
        );
      });
    });
    const response = await local(`${origin}/`, {
      method: 'POST',
      headers: { 'x-test': 'yes' },
      body: 'hello',
    });
    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(await response.text()).toBe('POST yes hello');
    expect((await local(`${origin}/empty`)).status).toBe(204);
  });

  it('checks where a redirect leads, and keeps credentials from other origins', async () => {
    const seen: (string | undefined)[] = [];
    const other = await serving((request, response) => {
      seen.push(request.method, request.headers.authorization);
      response.end('arrived');
    });
    const origin = await serving((request, response) => {
      const to = { '/away': other, '/loop': '/loop' }[request.url ?? ''];
      response.writeHead(302, { location: to ?? 'http://10.0.0.1/' }).end();
    });
    const init = { method: 'POST', headers: { authorization: 'secret' } };

    expect(await (await local(`${origin}/away`, init)).text()).toBe('arrived');
    expect(seen).toEqual(['GET', undefined]);
    await expect(local(`${origin}/inside`)).rejects.toBeInstanceOf(
      PrivateAddressError,
    );
    await expect(local(`${origin}/loop`)).rejects.toThrow('too often');
    await expect(
      local(`${origin}/away`, { redirect: 'error' }),
    ).rejects.toThrow('redirected to');
    expect((await local(`${origin}/away`, { redirect: 'manual' })).status).toBe(
      302,
    );
  });

  it('stops when the signal aborts or nobody answers', async () => {
    const origin = await serving(() => undefined);
    await expect(
      local(origin, { signal: AbortSignal.timeout(30) }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect(local('http://127.0.0.1:1/')).rejects.toThrow('ECONNREFUSED');
  });
});
