import {
  type ConfigSection,
  type ConfigValues,
  defineConfig,
  inject,
  InjectionToken,
  onStart,
  provide,
  provideConfig,
  type Provider,
  type settings,
} from '@tessellation/core';

import { type StorageSettings, storageShape } from './config.js';
import type { StorageBackend } from './files.js';
import { LocalBackend } from './local-backend.js';
import { MemoryBackend } from './memory-backend.js';
import { S3Backend } from './s3/s3-backend.js';
import { type CredentialsProvider, S3Client } from './s3/s3-client.js';
import { FileStorage } from './storage.js';

/** A storage: inject it to keep files, and configure it under `name`. */
export class StorageDefinition extends InjectionToken<FileStorage> {
  /** The storage's config section. */
  readonly config: ConfigSection<
    StorageSettings,
    settings.SettingsInput<typeof storageShape>
  >;

  constructor(readonly name: string) {
    super(`Storage(${name})`, {
      hint: `List provideStorage() for "${name}" in providers.`,
    });
    this.config = defineConfig(name, storageShape, {
      registeredBy: `provideStorage() for "${name}"`,
    });
  }
}

/**
 * Defines another storage, configured under the `name` section. `Storage` is
 * the one under `storage`.
 *
 * ```ts
 * export const Backups = defineStorage('backups');
 * provideStorage(Backups);
 * ```
 */
export function defineStorage(name: string): StorageDefinition {
  return new StorageDefinition(name);
}

/** The application's main storage, configured under `storage`. */
export const Storage = defineStorage('storage');

/** The main storage's type: a `FileStorage`. */
export type Storage = FileStorage;

export interface StorageOptions extends ConfigValues<
  StorageDefinition['config']
> {
  /**
   * Where the `s3` backend gets credentials, when they are not in the
   * settings: such as `fromNodeProviderChain()` from
   * `@aws-sdk/credential-providers`, for the role of a server or container.
   */
  credentials?: CredentialsProvider;
}

/**
 * Keeps files in S3 or a compatible service, or in a local directory.
 * Settings are defaults that the storage's config section overrides. Without
 * a definition, provides `Storage`.
 *
 * ```ts
 * provideStorage();
 * provideStorage(Backups, { backend: 's3', bucket: 'acme-backups' });
 * ```
 */
export function provideStorage(options?: StorageOptions): Provider[];
export function provideStorage(
  storage: StorageDefinition,
  options?: StorageOptions,
): Provider[];
export function provideStorage(
  first: StorageDefinition | StorageOptions = {},
  second: StorageOptions = {},
): Provider[] {
  const storage = first instanceof StorageDefinition ? first : Storage;
  const { credentials, ...values } =
    first instanceof StorageDefinition ? second : first;
  return [
    provideConfig(storage.config, values),
    provide(storage, {
      useFactory: () =>
        new FileStorage(
          storage.name,
          backendFor(inject(storage.config), credentials),
        ),
    }),
    onStart(() => {
      inject(storage);
      return undefined;
    }),
  ];
}

function backendFor(
  settings: StorageSettings,
  credentials: CredentialsProvider | undefined,
): StorageBackend {
  switch (settings.backend) {
    case 's3':
      return new S3Backend(
        new S3Client(settings, credentials),
        settings.prefix,
      );
    case 'local':
      return new LocalBackend(settings.directory);
    case 'memory':
      return new MemoryBackend();
  }
}
