import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 3999;
const ORIGIN = `http://127.0.0.1:${PORT}`;

export async function withServer({ file, env }, use) {
  const child = spawn(process.execPath, [`servers/${file}`], {
    env: { ...process.env, ...env, PORT: String(PORT) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = once(child, 'exit');
  try {
    await Promise.race([
      waitUntilReady(),
      exited.then(([code]) => {
        throw new Error(`servers/${file} exited with code ${code}.`);
      }),
    ]);
    return await use(ORIGIN);
  } finally {
    child.kill();
    await exited;
  }
}

async function waitUntilReady() {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`${ORIGIN}/users/1`)).ok) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(50);
  }
  throw new Error('Server did not start.', { cause: lastError });
}
