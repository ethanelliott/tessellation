import { codemod } from '../codemod/codemod.js';

const MOVED = new Set([
  'CONFIG_FORMATS',
  'CONFIG_OPTIONS',
  'CONFIG_SECTIONS',
  'DEFAULT_BUCKETS',
  'DEFAULT_REDACTED_KEYS',
  'formatJson',
  'formatPretty',
  'formatTraceparent',
  'HEALTH_SERVER_ROUTES',
  'HealthServerResponse',
  'HealthServerRoute',
  'LOG_LEVELS',
  'OtlpExporter',
  'OtlpExporterOptions',
  'parseTraceparent',
  'randomHex',
  'REDACTED',
  'registerProcessMetrics',
]);

export const integrationImports = codemod('@tessellation/core', (source) => {
  source.moveImports(
    '@tessellation/core',
    '@tessellation/core/integration',
    MOVED,
  );
});
