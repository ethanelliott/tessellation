import { realpathSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isClass } from '../di/class-token.js';
import { dependenciesOf } from '../di/depends-on.js';
import { Injector } from '../di/injector.js';
import {
  type MissingProvider,
  missingProvider,
} from '../di/missing-provider.js';
import { isObject } from '../util/objects.js';
import { SCOPED_PROVIDERS } from './scoped-providers.js';
import type { Mention, SourceFile } from './source-file.js';
import { findFile, INSTALLED, SourceGraph } from './source-graph.js';

export interface MissingProviderUse {
  readonly name: string;
  readonly places: readonly string[];
  readonly fix: string;
}

const LOADED_WITHIN = 250;

type Source = readonly [path: string, file: SourceFile];

interface Use extends Mention {
  readonly path: string;
  readonly token: unknown;
}

interface MissingUse extends Use {
  readonly provider: MissingProvider;
}

export async function findMissingProviders(
  injector: Injector,
  entry = process.argv.at(1),
): Promise<MissingProviderUse[]> {
  const start = entry === undefined ? undefined : findFile(entry);
  if (start === undefined || start.includes(INSTALLED)) {
    return [];
  }
  const main = realpathSync(start);
  const graph = new SourceGraph();
  graph.use(main);
  const modules = new LoadedModules(graph, main);
  const sources = [...graph.used];
  const found = await Promise.all(
    sources.map((source) => usesIn(modules, source)),
  );
  const elsewhere = sources.some(([, file]) => file.createsInjectors)
    ? await providedIn(modules, sources)
    : new Set();
  const missing = found
    .flat()
    .filter(({ token }) => !elsewhere.has(token))
    .flatMap((use) => {
      const provider = missingProvider(injector, use.token);
      return provider === undefined ? [] : [{ ...use, provider }];
    });
  return missing.length === 0
    ? []
    : grouped(await withoutScoped(injector, missing));
}

class LoadedModules {
  constructor(
    private readonly graph: SourceGraph,
    private readonly main: string,
  ) {}

  async valueOf([path, file]: Source, name: string): Promise<unknown> {
    const imported = file.imports.get(name);
    if (imported !== undefined) {
      return this.exportOf(
        this.graph.checkable(path, imported.from),
        imported.name,
      );
    }
    return file.exports.has(name) ? this.exportOf(path, name) : undefined;
  }

  private async exportOf(
    path: string | undefined,
    name: string,
  ): Promise<unknown> {
    if (path === undefined || path === this.main) {
      return undefined;
    }
    const loaded = await loadedModule(path);
    return isObject(loaded) ? Reflect.get(loaded, name) : undefined;
  }
}

async function loadedModule(path: string): Promise<unknown> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  const timer = setTimeout(resolve, LOADED_WITHIN, undefined);
  try {
    return await Promise.race([import(pathToFileURL(path).href), promise]);
    // eslint-disable-next-line tessellation/require-error-cause -- a module that cannot be loaded has no tokens to check.
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function usesIn(modules: LoadedModules, source: Source): Promise<Use[]> {
  const [, file] = source;
  const injected = await withTokens(modules, source, file.injected());
  const mentioned = await withTokens(
    modules,
    source,
    [...file.imports.keys()].flatMap((name) => file.mentions(name)),
  );
  const injecting = mentioned.filter(
    ({ token }) => dependenciesOf(token).length > 0 && !isClass(token),
  );
  return [...injected, ...injecting].toSorted((a, b) => a.line - b.line);
}

async function withTokens(
  modules: LoadedModules,
  source: Source,
  mentions: readonly Mention[],
): Promise<Use[]> {
  const [path, { imports }] = source;
  return Promise.all(
    mentions.map(async ({ name, line }) => {
      const exported = imports.get(name)?.name ?? name;
      return {
        name: exported === 'default' ? name : exported,
        line,
        path,
        token: await modules.valueOf(source, name),
      };
    }),
  );
}

async function providedIn(
  modules: LoadedModules,
  sources: readonly Source[],
): Promise<Set<unknown>> {
  const provided = sources.flatMap((source) =>
    source[1].provided().map((name) => modules.valueOf(source, name)),
  );
  return new Set(await Promise.all(provided));
}

async function withoutScoped(
  parent: Injector,
  uses: readonly MissingUse[],
): Promise<MissingUse[]> {
  const scopes = (parent.get(SCOPED_PROVIDERS, { optional: true }) ?? [])
    .flat()
    .map((providers) => Injector.create({ name: 'scope', parent, providers }));
  const missing = uses.filter(({ token }) =>
    scopes.every((scope) => missingProvider(scope, token) !== undefined),
  );
  await Promise.all(scopes.map((scope) => scope.destroy()));
  return missing;
}

function grouped(uses: readonly MissingUse[]): MissingProviderUse[] {
  return [...Map.groupBy(uses, ({ provider }) => provider.token).values()].map(
    (group) => ({
      name: group[0].name,
      fix: group[0].provider.fix,
      places: [
        ...new Set(
          group.map(
            ({ path, line }) => `${relative(process.cwd(), path)}:${line}`,
          ),
        ),
      ],
    }),
  );
}
