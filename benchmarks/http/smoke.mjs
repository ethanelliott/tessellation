import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { withServer } from './server-process.mjs';
import { user } from './servers/common.mjs';

const servers = [
  { file: 'uws-raw.mjs' },
  { file: 'node-raw.mjs' },
  { file: 'fastify.mjs' },
  { file: 'hono.mjs' },
  { file: 'tessellation.mjs', env: { TRANSPORT: 'uws' } },
  { file: 'tessellation.mjs', env: { TRANSPORT: 'uws', VALIDATE: '1' } },
  { file: 'tessellation.mjs', env: { TRANSPORT: 'node' } },
];

for (const server of servers) {
  await withServer(server, async (origin) => {
    const response = await fetch(`${origin}/users/42`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), user('42'));
  });
  console.log(`ok ${server.file} ${JSON.stringify(server.env ?? {})}`);
}

const { stdout } = await promisify(execFile)(process.execPath, ['engine.mjs'], {
  env: { ...process.env, ENGINE_SECONDS: '0.1', ENGINE_WARMUP: '0.1' },
});
console.log(stdout.trim());
