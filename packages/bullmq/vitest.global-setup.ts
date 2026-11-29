/**
 * Gives the tests a Redis-compatible server: `REDIS_URL` if it is set (CI
 * provides one), otherwise a throwaway `redis:8-alpine` container through
 * Docker. Set `BULLMQ_TEST_HASHTAGS=true` to run the tests with hashtagged
 * queue names, as Dragonfly and Redis Cluster need.
 */
import { execFileSync } from 'node:child_process';

import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    redisUrl: string;
    hashtags: boolean;
  }
}

const IMAGE = 'redis:8-alpine';

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

export default async function setup(project: TestProject): Promise<() => void> {
  project.provide('hashtags', process.env['BULLMQ_TEST_HASHTAGS'] === 'true');

  const existing = process.env['REDIS_URL'];
  if (existing !== undefined && existing !== '') {
    project.provide('redisUrl', existing);
    return () => undefined;
  }

  let container: string;
  try {
    container = docker(
      'run',
      '--detach',
      '--rm',
      '--publish',
      '127.0.0.1::6379',
      IMAGE,
    );
  } catch (error) {
    throw new Error(
      'The bullmq tests need Redis: set REDIS_URL, or make Docker available so they can start a container.',
      { cause: error },
    );
  }
  const port = docker('port', container, '6379/tcp').split(':').at(-1);
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (docker('exec', container, 'redis-cli', 'ping') === 'PONG') {
        break;
      }
    } catch {
      // not up yet
    }
    if (attempt > 50) {
      docker('rm', '--force', container);
      throw new Error('Redis did not start.');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  project.provide('redisUrl', `redis://127.0.0.1:${port}`);
  return () => {
    docker('rm', '--force', container);
  };
}
