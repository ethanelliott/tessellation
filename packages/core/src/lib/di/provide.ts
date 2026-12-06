import type { Provider } from './provider.js';
import type { ProviderToken, Type } from './token.js';

/** How `provide()` supplies a value of type `T`. */
export type ProviderDefinition<T> =
  | { useValue: T }
  | { useClass: Type<T> }
  | { useFactory: () => T }
  | { useExisting: ProviderToken<T> };

/**
 * Creates a provider whose value is type-checked against the token. A multi
 * provider supplies one element of the token's array.
 *
 * ```ts
 * provide(PORT, { useValue: 8080 });
 * provide(Clock, { useClass: SystemClock });
 * provide(PLUGINS, { useValue: audit, multi: true });
 * ```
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
