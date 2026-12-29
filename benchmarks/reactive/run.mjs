import { execFileSync } from 'node:child_process';

for (const file of [
  'requests.mjs',
  'pipelines.mjs',
  'fan-out.mjs',
  'memory.mjs',
]) {
  execFileSync(process.execPath, ['--expose-gc', file], { stdio: 'inherit' });
}
