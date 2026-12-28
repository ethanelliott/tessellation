import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bundle, entryPoints } from './bundle.mts';

describe('entryPoints', () => {
  it('lists the source of each export and each command', () => {
    expect(
      entryPoints({
        exports: {
          './package.json': './package.json',
          '.': {
            '@tessellation/source': './src/index.ts',
            import: './dist/index.js',
          },
          './testing': {
            '@tessellation/source': './src/testing.ts',
            import: './dist/testing.js',
          },
        },
        bin: { sample: './dist/bin/sample.js' },
      }),
    ).toEqual(['./src/index.ts', './src/testing.ts', './src/bin/sample.ts']);
  });

  it('lists the source of each migration once', () => {
    expect(
      entryPoints(
        { exports: {} },
        {
          generators: {
            first: { implementation: './dist/migrations/v4/renames.js#first' },
            second: {
              implementation: './dist/migrations/v4/renames.js#second',
            },
          },
        },
      ),
    ).toEqual(['./src/migrations/v4/renames.ts']);
  });
});

describe('bundle', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'tessellation-bundle-'));
    mkdirSync(join(directory, 'src'));
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(directory, 'src/shared.ts'),
      `export class Shared extends Error {}
       export const environment = () => process.env.NODE_ENV;`,
    );
    for (const entry of ['index', 'testing']) {
      writeFileSync(
        join(directory, `src/${entry}.ts`),
        `export { environment, Shared } from './shared.js';`,
      );
    }
    bundle(directory, ['./src/index.ts', './src/testing.ts']);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  function load(entry: string): Promise<Record<string, () => unknown>> {
    return import(pathToFileURL(join(directory, `dist/${entry}.js`)).href);
  }

  it('shares one class between entry points and keeps its name', async () => {
    const index = await load('index');
    const testing = await load('testing');
    expect(index['Shared']).toBe(testing['Shared']);
    expect(index['Shared'].name).toBe('Shared');
  });

  it('reads NODE_ENV when it runs, not when it is built', async () => {
    const { environment } = await load('index');
    vi.stubEnv('NODE_ENV', 'staging');
    expect(environment()).toBe('staging');
  });
});
