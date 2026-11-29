import type { Provider } from './provider.js';
import type { ProviderToken, Type } from './token.js';

/** How `provide()` supplies a value of type `T`. */
export type ProviderDefinition<T> =
  | { useValue: T }
  | { useClass: Type<T> }
  | { useFactory: () => T }
  | { useExisting: ProviderToken<T> };

/**
 * Creates a provider whose value is type-checked against the token.
 *
 * ```ts
 * provide(PORT, { useValue: 8080 });             // ok
 * provide(PORT, { useValue: '8080' });           // compile error
 * provide(Clock, { useClass: SystemClock });
 * provide(PLUGINS, { useValue: audit, multi: true }); // PLUGINS: InjectionToken<Plugin[]>
 * ```
 *
 * For a multi provider the token's type is an array and each provider
 * supplies one element of it.
 */
export function provide<T>(
  token: ProviderToken<readonly T[]>,
  definition: ProviderDefinition<NoInfer<T>> & { multi: true },
): Provider;
export function provide<T>(
  token: ProviderToken<T>,
  definition: ProviderDefinition<NoInfer<T>> & { multi?: false },
): Provider;
export function provide(
  token: ProviderToken<unknown>,
  definition: ProviderDefinition<unknown> & { multi?: boolean },
): Provider {
  return { ...definition, provide: token };
}
