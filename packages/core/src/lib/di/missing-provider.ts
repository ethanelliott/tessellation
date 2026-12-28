import { hintFor } from './class-token.js';
import { dependenciesOf } from './depends-on.js';
import type { Injector } from './injector.js';
import { InjectionToken, type ProviderToken, tokenName } from './token.js';

export interface MissingProvider {
  readonly token: unknown;
  readonly fix: string;
}

export function missingProvider(
  injector: Injector,
  token: unknown,
): MissingProvider | undefined {
  if (isToken(token) && injector.has(token)) {
    return undefined;
  }
  const dependencies = dependenciesOf(token);
  for (const dependency of dependencies) {
    const missing = missingProvider(injector, dependency);
    if (missing !== undefined) {
      return missing;
    }
  }
  return dependencies.length > 0 || !isToken(token)
    ? undefined
    : {
        token,
        fix:
          hintFor(token) ??
          `List a provider for ${tokenName(token)} in providers.`,
      };
}

function isToken(value: unknown): value is ProviderToken<unknown> {
  return value instanceof InjectionToken || typeof value === 'function';
}
