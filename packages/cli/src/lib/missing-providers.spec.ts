import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGES = resolve(import.meta.dirname, '../../..');
const DIRECTORY = resolve(
  import.meta.dirname,
  '../../out-tsc/missing-providers',
);
const LIBRARIES = readdirSync(PACKAGES).filter(
  (name) => name !== 'cli' && existsSync(join(PACKAGES, name, 'package.json')),
);

beforeEach(() => {
  rmSync(DIRECTORY, { recursive: true, force: true });
  write('package.json', '{ "type": "module" }');
  const scope = join(DIRECTORY, 'node_modules/@tessellation');
  mkdirSync(scope, { recursive: true });
  for (const name of LIBRARIES) {
    symlinkSync(join(PACKAGES, name), join(scope, name));
  }
});

afterEach(() => {
  rmSync(DIRECTORY, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  const file = join(DIRECTORY, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function run(...args: string[]): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: DIRECTORY,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 30_000,
  });
  return { status, output: stdout + stderr };
}

function missing(output: string): string[] {
  return [...output.matchAll(/(\w+, used in .*?), lacks a provider/g)].map(
    ([, found]) => found,
  );
}

function doctor(providers = ''): string[] {
  write(
    'src/main.ts',
    `
      import { bootstrapApplication } from '@tessellation/core';
      import { provideHttp, provideRoutes } from '@tessellation/http';
      import { noteRoutes } from './notes.ts';

      await bootstrapApplication({
        providers: [provideRoutes(noteRoutes), provideHttp({ port: 0 }), ${providers}],
      });
    `,
  );
  return missing(run('src/main.ts', 'run', 'doctor').output);
}

describe('the check for missing providers', () => {
  it('warns once the application has started, with the place and the fix', () => {
    write(
      'src/main.ts',
      `
        import { bootstrapApplication } from '@tessellation/core';
        import { Notes } from './notes.ts';
        const app = await bootstrapApplication();
        console.log(typeof Notes);
        setTimeout(() => app.stop(), 500);
      `,
    );
    write(
      'src/notes.ts',
      `import { Cache, inject } from '@tessellation/core';
       export class Notes {
         private readonly cache = inject(Cache);
         readonly again = () => inject(Cache);
       }`,
    );

    const { status, output } = run('src/main.ts');

    expect(status).toBe(0);
    expect(output.indexOf('lacks a provider')).toBeGreaterThan(
      output.indexOf('"Started"'),
    );
    expect(output).toContain(
      'Cache, used in src/notes.ts:3 and 1 other place, lacks a provider. Add provideCache() to providers',
    );
  });

  it('makes doctor fail', () => {
    write(
      'src/main.ts',
      `
        import { bootstrapApplication, inject, Locks as L, provideCommand } from '@tessellation/core';
        await bootstrapApplication({
          providers: [
            provideCommand({ name: 'a', description: 'A', run: () => { inject(L); } }),
          ],
        });
      `,
    );

    const { status, output } = run('src/main.ts', 'run', 'doctor');

    expect(status).toBe(1);
    expect(missing(output)).toEqual(['Locks, used in src/main.ts:5']);
  });

  it('knows definitions and functions that inject', () => {
    write(
      'src/definitions.ts',
      `
        import { defineFlags, defineQueue, defineToken } from '@tessellation/core';
        export const Added = defineQueue<{ id: number }>('added');
        export const flags = defineFlags({ fast: true });
        export const invitation = defineToken<string>('invitation', { expiresIn: '1h' });
      `,
    );
    write(
      'src/notes.ts',
      `
        import { inject } from '@tessellation/core';
        import { routes, signedUrl } from '@tessellation/http';
        import { Added, flags, invitation } from './definitions.ts';
        export const noteRoutes = routes('/notes', (r) => [
          r.get('/a', { handler: async () => void (await inject(Added).add({ id: 1 })) }),
          r.get('/b', { handler: () => flags.isOn('fast') }),
          r.get('/c', { handler: () => invitation.create('a') }),
          r.get('/d', { handler: () => signedUrl('GET', 'a', {}, { expiresIn: '1m' }) }),
        ]);
      `,
    );

    expect(doctor()).toEqual([
      'Added, used in src/notes.ts:6',
      'flags, used in src/notes.ts:7',
      'invitation, used in src/notes.ts:8 and 1 other place',
    ]);
  });

  it('knows what a provider creates', () => {
    write(
      'src/notes.ts',
      `
        import { provide } from '@tessellation/core';
        import { routes, SESSION_STORE } from '@tessellation/http';
        import { RedisSessionStore } from '@tessellation/redis';
        export const sessions = provide(SESSION_STORE, { useClass: RedisSessionStore });
        export const noteRoutes = routes('/notes', () => []);
      `,
    );

    expect(doctor()).toEqual(['RedisSessionStore, used in src/notes.ts:5']);
  });

  it('accepts what routes and injectors of their own provide', () => {
    write(
      'src/tokens.ts',
      `
        import { inject, Injector, InjectionToken, provide } from '@tessellation/core';
        import { HttpRequest } from '@tessellation/http';
        export const CALLER = new InjectionToken<string>('CALLER');
        export const TASK = new InjectionToken<string>('TASK');
        export const NOBODY = new InjectionToken<string>('NOBODY');
        export const caller = provide(CALLER, {
          useFactory: () => inject(HttpRequest).path,
        });
        export const child = (parent: Injector) =>
          Injector.create({ parent, providers: [provide(TASK, { useValue: 'a' })] });
      `,
    );
    write(
      'src/notes.ts',
      `
        import { inject } from '@tessellation/core';
        import { routes } from '@tessellation/http';
        import { CALLER, caller, child, NOBODY, TASK } from './tokens.ts';
        export const task = () => [inject(TASK), child];
        export const noteRoutes = routes('/notes', { providers: [caller] }, (r) => [
          r.get('/', { handler: () => inject(CALLER) }),
          r.get('/nobody', { handler: () => inject(NOBODY) }),
        ]);
      `,
    );

    expect(doctor()).toEqual(['NOBODY, used in src/notes.ts:8']);
  });

  it('leaves out what the application does not use', () => {
    write(
      'src/library/index.ts',
      `
        export * from './used.ts';
        export * from './unused.ts';
        export type { Shape } from './shape.ts';
      `,
    );
    write(
      'src/library/used.ts',
      `
        import { Cache, inject } from '@tessellation/core';
        export class Used { readonly cache = inject(Cache, { optional: true }); }
      `,
    );
    write(
      'src/library/unused.ts',
      `
        import { inject, Locks } from '@tessellation/core';
        export class Unused { readonly locks = inject(Locks); }
      `,
    );
    write('src/library/shape.ts', 'export interface Shape { a: string }');
    write(
      'src/notes.ts',
      `
        import { inject } from '@tessellation/core';
        import { routes } from '@tessellation/http';
        import { type Shape, Used } from './library/index.ts';
        // inject(Unused)
        export const noteRoutes = routes('/notes', (r) => [
          r.get('/', { handler: (): Shape => ({ a: String(inject(Used).cache) }) }),
        ]);
      `,
    );

    expect(doctor()).toEqual([]);
  });

  it('does not wait for modules that wait for the application', () => {
    write('src/main.ts', `import './server.ts';`);
    write(
      'src/server.ts',
      `
        import { bootstrapApplication, Cache, inject } from '@tessellation/core';
        import { Notes } from './notes.ts';
        export const NAME = 'server';
        export class Server { readonly notes = inject(Notes); }
        await bootstrapApplication();
      `,
    );
    write(
      'src/notes.ts',
      `
        import { inject, Locks } from '@tessellation/core';
        import { NAME, Server } from './server.ts';
        export class Notes {
          readonly locks = inject(Locks);
          readonly name = () => [NAME, inject(Server)];
        }
      `,
    );

    const { status, output } = run('src/main.ts', 'run', 'doctor');

    expect(missing(output)).toEqual(['Locks, used in src/notes.ts:5']);
    expect(status).toBe(1);
  });
});

describe('what the packages declare with dependsOn()', () => {
  it.each(LIBRARIES)('covers everything that %s exports', (name) => {
    write(
      'check.js',
      `
          import { createApplication, InjectionToken, NoProviderError } from '@tessellation/core';
          import * as exported from '@tessellation/${name}';

          const undeclared = [];
          for (const [name, token] of Object.entries(exported)) {
            const { injector } = createApplication();
            if (typeof token !== 'function' && !(token instanceof InjectionToken)) continue;
            if (!injector.has(token)) continue;
            try {
              injector.get(token);
            } catch (error) {
              if (error instanceof NoProviderError) undeclared.push(name + ': ' + error.message);
            }
          }
          console.log(JSON.stringify({ undeclared }));
          process.exit();
        `,
    );

    expect(run('check.js').output).toContain('{"undeclared":[]}');
  });
});
