import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { type CompiledRoute, compileRoutes, joinPaths } from './compile.js';
import { weakEtag } from './etag.js';
import { notFound } from './errors.js';
import { buildOpenApi, type OpenApiInfo } from './openapi.js';
import { reply } from './reply.js';
import { routes } from './routes.js';

const ASSETS: Record<string, string> = {
  'swagger-ui.css': 'text/css; charset=utf-8',
  'swagger-ui-bundle.js': 'text/javascript; charset=utf-8',
  'swagger-ui-standalone-preset.js': 'text/javascript; charset=utf-8',
  'favicon-32x32.png': 'image/png',
  'favicon-16x16.png': 'image/png',
};

export interface DocsOptions extends OpenApiInfo {
  /** Where Swagger UI is served, such as `/docs`. */
  path: string;
  /** OpenAPI security schemes by name, from the auth strategies. */
  securitySchemes?: Readonly<Record<string, unknown>>;
}

/**
 * Routes serving Swagger UI at `path` and the OpenAPI document at
 * `path/openapi.json`, built from `apiRoutes`. Assets come from the bundled
 * `swagger-ui-dist` package and are held in memory.
 */
export function docsRoutes(
  apiRoutes: readonly CompiledRoute[],
  options: DocsOptions,
): CompiledRoute[] {
  const { path, securitySchemes, ...info } = options;
  const spec = JSON.stringify(buildOpenApi(apiRoutes, info, securitySchemes));
  const specTag = weakEtag(spec);
  const specUrl = joinPaths(path, '/openapi.json');
  const page = indexPage(info.title, joinPaths(path, '/'), specUrl);
  const assets = loadAssets();
  const cache = { 'cache-control': 'public, max-age=86400' };

  const tree = routes(path, { hidden: true }, (r) => [
    r.get('/', {
      handler: () =>
        reply(200, page, { 'content-type': 'text/html; charset=utf-8' }),
    }),
    r.get('/openapi.json', {
      handler: () =>
        reply(200, spec, { 'content-type': 'application/json', etag: specTag }),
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

function indexPage(title: string, base: string, specUrl: string): string {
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
      url: ${JSON.stringify(specUrl).replaceAll('<', '\\u003c')},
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

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
