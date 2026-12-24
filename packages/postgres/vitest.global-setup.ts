import { execFileSync } from 'node:child_process';

import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string;
  }
}

const IMAGE = 'postgres:18-alpine';
const PASSWORD = 'postgres';

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

function startContainer(): string {
  try {
    return docker(
      'run',
      '--detach',
      '--rm',
      '--env',
      `POSTGRES_PASSWORD=${PASSWORD}`,
      '--publish',
      '127.0.0.1::5432',
      IMAGE,
    );
  } catch (error) {
    throw new Error(
      'The postgres tests need PostgreSQL: set POSTGRES_URL, or make Docker available so they can start a container.',
      { cause: error },
    );
  }
}

async function waitUntilReady(container: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      docker('exec', container, 'pg_isready', '--host', '127.0.0.1');
      return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  docker('rm', '--force', container);
  throw new Error('PostgreSQL did not start.', { cause: lastError });
}

export default async function setup(project: TestProject): Promise<() => void> {
  const existing = process.env['POSTGRES_URL'];
  if (existing !== undefined && existing !== '') {
    project.provide('postgresUrl', existing);
    return () => undefined;
  }
  const container = startContainer();
  await waitUntilReady(container);
  const port = docker('port', container, '5432/tcp').split(':').at(-1);
  project.provide(
    'postgresUrl',
    `postgres://postgres:${PASSWORD}@127.0.0.1:${port}/postgres`,
  );
  return () => {
    docker('rm', '--force', container);
  };
}
