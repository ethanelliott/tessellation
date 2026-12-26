import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    oracleUrl: string;
  }
}

const IMAGE = 'gvenzl/oracle-free:23-slim-faststart';
const PASSWORD = 'oracle';

function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function startContainer(): string {
  try {
    return docker(
      'run',
      '--detach',
      '--rm',
      '--env',
      `ORACLE_PASSWORD=${PASSWORD}`,
      '--publish',
      '127.0.0.1::1521',
      IMAGE,
    );
  } catch (error) {
    throw new Error(
      'The oracle tests need Oracle Database 23ai or later: set ORACLE_URL to a user who may create users, or make Docker available so they can start a container.',
      { cause: error },
    );
  }
}

function allowManyConnections(container: string): void {
  execFileSync(
    'docker',
    ['exec', '--interactive', container, 'sqlplus', '-s', '/', 'as', 'sysdba'],
    { input: readFileSync(join(import.meta.dirname, 'test-database.sql')) },
  );
}

async function waitUntilReady(container: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      docker('exec', container, 'healthcheck.sh');
      return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  docker('rm', '--force', container);
  throw new Error('Oracle Database did not start.', { cause: lastError });
}

export default async function setup(project: TestProject): Promise<() => void> {
  const existing = process.env['ORACLE_URL'];
  if (existing !== undefined && existing !== '') {
    project.provide('oracleUrl', existing);
    return () => undefined;
  }
  const container = startContainer();
  await waitUntilReady(container);
  allowManyConnections(container);
  await waitUntilReady(container);
  const port = docker('port', container, '1521/tcp').split(':').at(-1);
  project.provide(
    'oracleUrl',
    `oracle://system:${PASSWORD}@127.0.0.1:${port}/FREEPDB1`,
  );
  return () => {
    docker('rm', '--force', container);
  };
}
