import { onStart } from '../application/hooks.js';
import { currentActor } from '../audit/audit.js';
import {
  type ConfigSection,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import { liveConfig } from '../config/live-config.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import {
  type Audience,
  type FlagRule,
  flagRule,
  includes,
} from './flag-rule.js';

type Audiences = Readonly<Record<string, Audience>>;

/** Feature flags, made by `defineFlags()`. */
export class Flags<Name extends string = string> {
  /** The names of the flags. */
  readonly names: readonly Name[];
  /** The `flags` config section. */
  readonly config: ConfigSection<Audiences>;
  private readonly current: InjectionToken<() => Audiences>;

  constructor(defaults: Readonly<Record<Name, FlagRule>>) {
    const rules = Object.entries<FlagRule>(defaults);
    this.names = Object.keys(defaults).filter((name): name is Name =>
      Object.hasOwn(defaults, name),
    );
    this.config = defineConfig(
      'flags',
      Object.fromEntries(
        rules.map(([name, rule]) => [name, flagRule().default(rule)]),
      ),
      { registeredBy: 'provideFlags()' },
    );
    this.current = new InjectionToken('flags', {
      factory: () => liveConfig(this.config),
    });
    dependsOn(this, this.config);
  }

  /**
   * Whether a flag is on for `id`: by default the signed-in user, or who else
   * `withActor()` names. The answer for an id stays the same while the flag's
   * share does, and remains yes as it grows. Without an id, only a flag that
   * is on for everyone is on. Call it in an injection context.
   */
  isOn(name: Name, id: string | undefined = currentActor()?.id): boolean {
    return includes(inject(this.current)()[name], name, id);
  }

  /** Every flag by name, on or off for `id`, such as for a web page to use. */
  all(id: string | undefined = currentActor()?.id): Record<Name, boolean> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- fromEntries() forgets the names.
    return Object.fromEntries(
      this.names.map((name) => [name, this.isOn(name, id)]),
    ) as Record<Name, boolean>;
  }
}

/**
 * Defines an application's feature flags, and who each is on for unless the
 * `flags` config section says otherwise: `true`, `false`, a share of users
 * such as `20%`, or `{ for: ['ada'], share: '20%' }`.
 *
 * ```ts
 * export const flags = defineFlags({ newCheckout: false, fastSearch: '20%' });
 *
 * providers: [provideFlags(flags)]
 *
 * if (flags.isOn('fastSearch')) { ... }
 * ```
 */
export function defineFlags<const Name extends string>(
  defaults: Readonly<Record<Name, FlagRule>>,
): Flags<Name> {
  return new Flags(defaults);
}

/**
 * Reads the flags of `defineFlags()` from the `flags` config section. With
 * `provideConfigReload()` they change without a restart.
 */
export function provideFlags(flags: Flags): Provider[] {
  return [
    ...provideConfig(flags.config),
    onStart(() => {
      liveConfig(flags.config);
      return undefined;
    }),
  ];
}
