import { execFileSync } from 'node:child_process';

export function releaseTags(): string[] {
  return execFileSync('git', ['tag', '--list', 'v*'], { encoding: 'utf8' })
    .split('\n')
    .filter((tag) => tag !== '');
}
