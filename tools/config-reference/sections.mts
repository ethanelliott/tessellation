export interface SectionSource {
  readonly key: string;
  readonly prefix?: string;
  readonly file: string;
  readonly shape: string;
  readonly provider: string;
}

export const SECTIONS: readonly SectionSource[] = [
  {
    key: 'application',
    file: 'packages/core/src/lib/application/application-config.ts',
    shape: 'shape',
    provider: 'every application',
  },
  {
    key: 'logging',
    file: 'packages/core/src/lib/logging/logging-config.ts',
    shape: 'loggingShape',
    provider: 'every application',
  },
  {
    key: 'errorReporting',
    file: 'packages/core/src/lib/error-reporting/error-reporting.ts',
    shape: 'errorReportingShape',
    provider: '`provideErrorReporting()`',
  },
  {
    key: 'otel',
    file: 'packages/core/src/lib/otlp/otel-config.ts',
    shape: 'otelShape',
    provider: 'every application',
  },
  {
    key: 'topics',
    file: 'packages/core/src/lib/topics/topic-backend.ts',
    shape: 'topics',
    provider: 'every application',
  },
  {
    key: 'cache',
    file: 'packages/core/src/lib/cache/cache-backend.ts',
    shape: 'cache',
    provider: '`provideCache()`',
  },
  {
    key: 'locks',
    file: 'packages/core/src/lib/locks/lock-backend.ts',
    shape: 'locks',
    provider: '`provideLocks()`',
  },
  {
    key: 'threads',
    file: 'packages/core/src/lib/threads/threads.ts',
    shape: 'threads',
    provider: '`provideThreads()`',
  },
  {
    key: 'jobs',
    file: 'packages/core/src/lib/jobs/jobs.ts',
    shape: 'jobsShape',
    provider: '`provideJob()`',
  },
  {
    key: 'health',
    file: 'packages/core/src/lib/health/health-server.ts',
    shape: 'healthShape',
    provider: '`provideHealthServer()`',
  },
  {
    key: 'metrics',
    file: 'packages/core/src/lib/metrics/provide-metrics.ts',
    shape: 'metricsShape',
    provider: '`provideMetrics()`',
  },
  {
    key: 'tracing',
    file: 'packages/core/src/lib/tracing/provide-tracing.ts',
    shape: 'tracingShape',
    provider: '`provideTracing()`',
  },
  {
    key: 'httpClients',
    prefix: 'httpClients.<name>',
    file: 'packages/core/src/lib/http-client/config.ts',
    shape: 'clientShape',
    provider: '`provideHttpClient()`',
  },
  {
    key: 'encryption',
    file: 'packages/core/src/lib/encryption/encryption.ts',
    shape: 'encryption',
    provider: '`provideEncryption()`',
  },
  {
    key: 'http',
    file: 'packages/http/src/lib/config.ts',
    shape: 'httpShape',
    provider: '`provideHttp()` from `@tessellation/http`',
  },
  {
    key: 'webPush',
    file: 'packages/http/src/lib/push/web-push.ts',
    shape: 'shape',
    provider: '`provideWebPush()`',
  },
  {
    key: 'postgres',
    file: 'packages/postgres/src/lib/config.ts',
    shape: 'postgresShape',
    provider:
      '`provideDatabase()` from `@tessellation/postgres`; a database from `defineDatabase(name)` reads the same settings under `name`',
  },
  {
    key: 'sqlite',
    file: 'packages/sqlite/src/lib/config.ts',
    shape: 'sqliteShape',
    provider:
      '`provideDatabase()` from `@tessellation/sqlite`; a database from `defineDatabase(name)` reads the same settings under `name`',
  },
  {
    key: 'oracle',
    file: 'packages/oracle/src/lib/config.ts',
    shape: 'oracleShape',
    provider:
      '`provideDatabase()` from `@tessellation/oracle`; a database from `defineDatabase(name)` reads the same settings under `name`',
  },
  {
    key: 'queues',
    file: 'packages/core/src/lib/queues/config.ts',
    shape: 'shape',
    provider:
      '`provideQueues()` from `@tessellation/postgres`, `@tessellation/sqlite` or `@tessellation/oracle`',
  },
  {
    key: 'bullmq',
    file: 'packages/bullmq/src/lib/config.ts',
    shape: 'shape',
    provider: '`provideBullMQ()` from `@tessellation/bullmq`',
  },
  {
    key: 'redis',
    file: 'packages/redis/src/lib/config.ts',
    shape: 'shape',
    provider: '`provideRedis()` from `@tessellation/redis`',
  },
  {
    key: 'mail',
    file: 'packages/mail/src/lib/config.ts',
    shape: 'shape',
    provider: '`provideMail()` from `@tessellation/mail`',
  },
  {
    key: 'vite',
    file: 'packages/http/src/lib/vite/config.ts',
    shape: 'shape',
    provider: '`provideVite()`',
  },
  {
    key: 'dashboard',
    file: 'packages/http/src/lib/dashboard/config.ts',
    shape: 'dashboardShape',
    provider: '`provideDashboard()` from `@tessellation/http/dashboard`',
  },
  {
    key: 'storage',
    file: 'packages/storage/src/lib/config.ts',
    shape: 'storageShape',
    provider: '`provideStorage()` from `@tessellation/storage`',
  },
];
