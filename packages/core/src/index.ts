export {
  assertInInjectionContext,
  inject,
  type InjectOptions,
  runInInjectionContext,
} from './lib/di/inject.js';
export {
  DestroyRef,
  Injector,
  type InjectorOptions,
} from './lib/di/injector.js';
export { provide, type ProviderDefinition } from './lib/di/provide.js';
export type {
  ClassProvider,
  ExistingProvider,
  FactoryProvider,
  Provider,
  ValueProvider,
} from './lib/di/provider.js';
export {
  type AbstractType,
  InjectionToken,
  type ProvidedIn,
  type ProviderToken,
  type Type,
} from './lib/di/token.js';
export {
  CircularDependencyError,
  InjectionContextError,
  InjectorDestroyedError,
  InvalidProviderError,
  NoProviderError,
} from './lib/di/errors.js';
export {
  Application,
  type ApplicationOptions,
  type ApplicationState,
  ApplicationStateError,
  createApplication,
  ShutdownTimeoutError,
} from './lib/application/application.js';
export {
  bootstrapApplication,
  type BootstrapOptions,
} from './lib/application/bootstrap.js';
export {
  type LifecycleHook,
  onShutdown,
  onStart,
} from './lib/application/hooks.js';
export {
  type HealthCheck,
  type HealthCheckFn,
  type HealthCheckOptions,
  type HealthCheckResult,
  type HealthReport,
  HealthService,
  type HealthStatus,
  LIVENESS_CHECKS,
  livenessCheck,
  READINESS_CHECKS,
  readinessCheck,
} from './lib/health/health.js';
export {
  HEALTH_SERVER_OPTIONS,
  HealthServer,
  type HealthServerOptions,
  provideHealthServer,
} from './lib/health/health-server.js';
