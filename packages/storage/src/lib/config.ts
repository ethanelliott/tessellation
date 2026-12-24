import { settings } from '@tessellation/core';

export const storageShape = {
  /** Where files go: `s3` for S3 and compatible services, `local` for a directory, or `memory` for tests. */
  backend: settings.oneOf(['s3', 'local', 'memory']).default('local'),
  /** The directory of the `local` backend. */
  directory: settings.string(/\S/, 'a directory').default('storage'),
  /** The bucket of the `s3` backend. */
  bucket: settings.string(
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    'a bucket name',
  ),
  /** The bucket's region. */
  region: settings.string(/^[\w-]+$/, 'a region').default('us-east-1'),
  /** URL of a compatible service, such as `https://<account>.r2.cloudflarestorage.com`. Defaults to Amazon S3. */
  endpoint: settings.string(/^https?:\/\/\S+$/, 'an http:// or https:// URL'),
  /** Put the bucket in the path instead of the host name. Defaults to true with an `endpoint`. */
  pathStyle: settings.boolean(),
  /** Starts the name of every object, such as `production/`. */
  prefix: settings.string().default(''),
  /** Access key id. */
  accessKeyId: settings.string(/^\S+$/, 'an access key id'),
  /** Secret access key; read it from a file with `${file:...}`. */
  secretAccessKey: settings.secret(),
  /** Session token of temporary credentials. */
  sessionToken: settings.secret(),
  /** Give up waiting for the service to answer after this long. */
  timeout: settings.duration().default('30s'),
};

/** Settings of a storage, under its config section. */
export type StorageSettings = settings.Settings<typeof storageShape>;
