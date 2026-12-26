import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import type { ApiVersions } from './api-versions.js';
import { type CompiledRoute, compileRoutes, joinPaths } from './compile.js';
import { notFound } from './errors.js';
import { weakEtag } from './etag.js';
import {
  buildOpenApi,
  type OpenApiDocument,
  type OpenApiInfo,
} from './openapi.js';
import { type Reply, reply } from './reply.js';
import { routes } from './routes.js';

const ASSETS: Record<string, string> = {
  'swagger-ui.css': 'text/css; charset=utf-8',
  'swagger-ui-bundle.js': 'text/javascript; charset=utf-8',
  'swagger-ui-standalone-preset.js': 'text/javascript; charset=utf-8',
  'favicon-32x32.png': 'image/png',
  'favicon-16x16.png': 'image/png',
};

export interface ApiOptions extends OpenApiInfo {
  securitySchemes?: Readonly<Record<string, unknown>>;
  optInSchemes?: ReadonlySet<string>;
  versions?: ApiVersions | undefined;
}

export interface DocsOptions extends ApiOptions {
  path: string;
}

interface Spec {
  readonly url: string;
  readonly name: string;
  readonly text: string;
  readonly etag: string;
}

export function docsRoutes(
  apiRoutes: readonly CompiledRoute[],
  options: DocsOptions,
): CompiledRoute[] {
  const { path, title } = options;
  const specs = createSpecs(apiRoutes, options);
  const newest = specs[0];
  const page = indexPage(title, joinPaths(path, '/'), specs);
  const sendSpec = ({ text, etag }: Spec): Reply =>
    reply(200, text, { 'content-type': 'application/json', etag });
  const assets = loadAssets();
  const cache = { 'cache-control': 'public, max-age=86400' };

  const tree = routes(path, { hidden: true }, (r) => [
    r.get('/', {
      handler: () =>
        reply(200, page, { 'content-type': 'text/html; charset=utf-8' }),
    }),
    r.get('/openapi.json', {
      handler: () => sendSpec(newest),
    }),
    r.get('/versions/:version/openapi.json', {
      handler: ({ params }) => {
        const spec = specs.find(({ name }) => name === params.version);
        if (spec === undefined) {
          throw notFound(`The API has no version ${params.version}.`);
        }
        return sendSpec(spec);
      },
    }),
    r.get('/:asset', {
      handler: ({ params }) => {
        const asset = assets.get(params.asset);
        if (asset === undefined) {
          throw notFound(`The docs have no asset named ${params.asset}.`);
        }
        return reply(200, asset.body, {
          'content-type': asset.type,
          etag: weakEtag(asset.body),
          ...cache,
        });
      },
    }),
  ]);

  return compileRoutes([tree]);
}

export function describeApi(
  routes: readonly CompiledRoute[],
  { securitySchemes, optInSchemes, versions, ...info }: ApiOptions,
  asked?: string,
): OpenApiDocument {
  if (versions === undefined) {
    if (asked !== undefined) {
      throw new Error(
        `There is no version "${asked}" of this API: it has no provideApiVersions().`,
      );
    }
    return buildOpenApi(routes, info, { securitySchemes, optInSchemes });
  }
  const version = asked ?? versions.newest;
  return buildOpenApi(
    versions.routesIn(version, routes),
    { ...info, version },
    {
      securitySchemes,
      optInSchemes,
      versionHeader: {
        name: versions.header,
        version,
        required: version !== versions.default,
        deprecated: versions.isDeprecated(version),
      },
    },
  );
}

function createSpecs(
  routes: readonly CompiledRoute[],
  { path, ...api }: DocsOptions,
): Spec[] {
  const spec = (name: string, url: string, version?: string): Spec => {
    const text = JSON.stringify(describeApi(routes, api, version));
    return { name, url: joinPaths(path, url), text, etag: weakEtag(text) };
  };
  return (
    api.versions?.list
      .toReversed()
      .map((version) =>
        spec(version, `/versions/${version}/openapi.json`, version),
      ) ?? [spec(api.version, '/openapi.json')]
  );
}

function loadAssets(): Map<string, { body: Uint8Array; type: string }> {
  const require = createRequire(import.meta.url);
  const directory = dirname(require.resolve('swagger-ui-dist/package.json'));
  return new Map(
    Object.entries(ASSETS).map(([name, type]) => [
      name,
      { body: readFileSync(join(directory, name)), type },
    ]),
  );
}

function indexPage(
  title: string,
  base: string,
  specs: readonly Spec[],
): string {
  const prefix = base === '/' ? '' : base;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="${prefix}/swagger-ui.css">
  <link rel="icon" type="image/png" href="${prefix}/favicon-32x32.png" sizes="32x32">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${prefix}/swagger-ui-bundle.js"></script>
  <script src="${prefix}/swagger-ui-standalone-preset.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      ${sources(specs)},
      dom_id: '#swagger-ui',
      deepLinking: true,
      presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
      layout: 'StandaloneLayout',
    });
  </script>
</body>
</html>
`;
}

function sources(specs: readonly Spec[]): string {
  const [{ url }] = specs;
  const [name, value] =
    specs.length === 1
      ? ['url', url]
      : ['urls', specs.map((spec) => ({ url: spec.url, name: spec.name }))];
  return `${name}: ${JSON.stringify(value).replaceAll('<', '\\u003c')}`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
