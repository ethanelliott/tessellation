import { readFileSync } from 'node:fs';

import { inject } from '../di/inject.js';
import type { ConfigIssue } from './config-error.js';
import {
  CONFIG_LAYERS,
  CONFIG_OPTIONS,
  TEST_CONFIG_LAYERS,
  TEST_MODE,
} from './config-options.js';
import type { ConfigSection } from './config-section.js';
import {
  type ConfigInputs,
  type ConfigReview,
  ConfigState,
} from './config-state.js';
import { CONFIG_FORMATS, formatsByExtension } from './formats.js';

/** What `reload()` of `ConfigService` found, by the keys of the sections. */
export interface ConfigReload {
  /** Sections with new values that something follows, with `liveConfig()` or `onConfigChange()`. */
  readonly applied: readonly string[];
  /** Sections with new values that nothing follows: they apply after a restart. */
  readonly needRestart: readonly string[];
}

type Listener = (next: ConfigState, previous: ConfigState) => unknown;

/** Loads, resolves and validates configuration. */
export class ConfigService {
  /** Active profiles, lowest precedence first. */
  readonly profiles: readonly string[];

  private readonly inputs: ConfigInputs;
  private readonly listeners = new Map<ConfigSection<unknown>, Set<Listener>>();
  private registered: readonly ConfigSection<unknown>[] = [];
  private state: ConfigState;

  constructor() {
    this.inputs = configInputs();
    this.profiles = this.inputs.profiles;
    this.state = new ConfigState(this.inputs);
  }

  /** Files that were loaded, lowest precedence first. */
  get files(): readonly string[] {
    return this.state.files;
  }

  /** The validated value of a section. Throws a `ConfigError` if invalid. */
  section<T>(section: ConfigSection<T>): T {
    return this.state.section(section);
  }

  /** Validates every section and rejects unknown top-level keys, throwing one `ConfigError`. */
  validate(sections: readonly ConfigSection<unknown>[]): void {
    this.registered = sections;
    this.state.validate(sections);
  }

  /**
   * What `tessellation doctor` reports: like `validate()`, but it doesn't
   * throw, and also finds placeholders without a value and secrets that are
   * written in the files.
   */
  review(sections: readonly ConfigSection<unknown>[]): ConfigReview {
    return this.state.review(sections);
  }

  /**
   * Reads the files and placeholders again. If all sections are valid, their
   * new values are used by `liveConfig()` and given to `onConfigChange()`;
   * otherwise throws a `ConfigError` and keeps the old ones. Values that were
   * injected stay as they are. `provideConfigReload()` calls this regularly.
   */
  async reload(): Promise<ConfigReload> {
    const previous = this.state;
    const next = new ConfigState(this.inputs);
    next.validate(this.registered);
    const changed = next.adoptUnchanged(previous, this.registered);
    this.state = next;

    const calls = changed.flatMap((section) =>
      [...(this.listeners.get(section) ?? [])].map(async (listener) => {
        await listener(next, previous);
      }),
    );
    const failures = (await Promise.allSettled(calls))
      .filter((result) => result.status === 'rejected')
      .map((result): unknown => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(
        failures,
        'The configuration changed, but not everything that follows it could apply it.',
      );
    }
    const isFollowed = (section: ConfigSection<unknown>): boolean =>
      (this.listeners.get(section)?.size ?? 0) > 0;
    return {
      applied: changed.filter(isFollowed).map(({ key }) => key),
      needRestart: changed
        .filter((section) => !isFollowed(section))
        .map(({ key }) => key),
    };
  }

  /** Calls `listener` when `reload()` finds a new value for `section`. Returns a function that stops it. */
  follow<T>(
    section: ConfigSection<T>,
    listener: (value: T, previous: T) => unknown,
  ): () => void {
    const listeners = this.listeners.get(section) ?? new Set();
    this.listeners.set(section, listeners);

    const added: Listener = (next, previous) =>
      listener(next.section(section), previous.section(section));
    listeners.add(added);
    return () => {
      listeners.delete(added);
    };
  }
}

function configInputs(): ConfigInputs {
  const options = inject(CONFIG_OPTIONS);
  const env = options.env ?? process.env;
  const issues: ConfigIssue[] = [];
  const profiles =
    options.profiles ?? parseProfiles(env['TESSELLATION_PROFILES']);
  for (const profile of profiles) {
    if (!/^[\w.-]+$/.test(profile)) {
      issues.push({
        path: '',
        message: `Invalid profile name "${profile}". Use letters, digits, ".", "_" and "-".`,
      });
    }
  }
  const environmentDirectory = env['TESSELLATION_CONFIG_DIR'];

  return {
    issues,
    layers: [
      ...(inject(CONFIG_LAYERS, { optional: true }) ?? []),
      ...(inject(TEST_MODE)
        ? (inject(TEST_CONFIG_LAYERS, { optional: true }) ?? [])
        : []),
    ],
    directory:
      options.directory === null
        ? null
        : (options.directory ?? environmentDirectory ?? 'config'),
    directoryRequired:
      options.directory !== undefined || environmentDirectory !== undefined,
    profiles,
    values: options.values,
    formats: formatsByExtension(
      inject(CONFIG_FORMATS, { optional: true }) ?? [],
    ),
    env,
    readFile: (file) => readFileSync(file, 'utf8'),
  };
}

function parseProfiles(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((profile) => profile.trim())
    .filter((profile) => profile !== '');
}
