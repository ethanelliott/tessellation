import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

type ProviderLists = readonly (readonly Provider[])[];

export const SCOPED_PROVIDERS = new InjectionToken<ProviderLists[]>(
  'SCOPED_PROVIDERS',
);

/**
 * Tells the check for missing providers which lists of providers the
 * application makes child injectors with, such as those of a route. `lists`
 * runs in the injection context.
 */
export function provideScopedProviders(lists: () => ProviderLists): Provider {
  return provide(SCOPED_PROVIDERS, { useFactory: lists, multi: true });
}
