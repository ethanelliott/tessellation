import { currentSignal, uninterruptible } from '@tessellation/core';
import { pause, untilAborted } from '@tessellation/core/integration';

import type { StorageSettings } from '../config.js';
import {
  encode,
  presignedUrl,
  type S3Credentials,
  signedHeaders,
  withQuery,
} from './signature.js';
import { StorageError } from './storage-error.js';
import { textOf } from './xml.js';

export type CredentialsProvider = () => Promise<S3Credentials>;

export interface S3Request {
  readonly method: string;
  readonly key?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
}

const ATTEMPTS = 4;
const EARLY = 5 * 60_000;

export class S3Client {
  private readonly bucket: URL;
  private readonly provider: CredentialsProvider;
  private credentials: Promise<S3Credentials> | undefined;

  constructor(
    private readonly settings: StorageSettings,
    provider: CredentialsProvider | undefined,
  ) {
    this.bucket = bucketUrl(settings);
    this.provider = provider ?? configured(settings);
  }

  async send(request: S3Request): Promise<Response> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.attempt(request);
      } catch (error) {
        if (attempt >= ATTEMPTS || !isTemporary(error)) {
          throw error;
        }
        await pause(
          100 * 2 ** attempt * (0.5 + Math.random()),
          currentSignal(),
        );
      }
    }
  }

  async presign(
    { method, key, query, headers = {} }: S3Request,
    expiresIn: number,
  ): Promise<string> {
    const url = presignedUrl(
      { method, url: this.url(key, query), headers },
      expiresIn,
      await this.signer(),
    );
    return url.href;
  }

  private async attempt(request: S3Request): Promise<Response> {
    const { method, key, query, headers = {}, body } = request;
    const url = this.url(key, query);
    const signed = signedHeaders(
      { method, url, headers },
      body,
      await this.signer(),
    );
    const response = await this.fetch(url, {
      method,
      headers: signed,
      redirect: 'manual',
      ...(body === undefined ? {} : { body }),
    });
    if (!response.ok) {
      throw refusal(await response.text(), response);
    }
    return response;
  }

  private async fetch(url: URL, init: RequestInit): Promise<Response> {
    const waiting = new AbortController();
    const timer = setTimeout(() => {
      waiting.abort(new Error('The storage service did not answer in time.'));
    }, this.settings.timeout);
    try {
      return await fetch(url, {
        ...init,
        signal: currentSignal(waiting.signal),
      });
    } catch (error) {
      currentSignal()?.throwIfAborted();
      throw new StorageError(
        `Could not reach the storage service at ${url.host}.`,
        { code: 'Unreachable', cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private url(key = '', query: Readonly<Record<string, string>> = {}): URL {
    const url = new URL(this.bucket);
    const base = url.pathname.replace(/\/$/, '');
    url.pathname = `${base}/${key.split('/').map(encode).join('/')}`;
    return withQuery(url, query);
  }

  private async signer(): Promise<{
    credentials: S3Credentials;
    region: string;
    now: Date;
  }> {
    const credentials = await untilAborted(
      () => uninterruptible(() => this.sharedCredentials()),
      currentSignal(),
    );
    return { credentials, region: this.settings.region, now: new Date() };
  }

  private async sharedCredentials(): Promise<S3Credentials> {
    this.credentials ??= this.provider();
    try {
      const credentials = await this.credentials;
      const { expiration } = credentials;
      if (expiration !== undefined && +expiration < Date.now() + EARLY) {
        this.credentials = undefined;
      }
      return credentials;
    } catch (error) {
      this.credentials = undefined;
      throw error;
    }
  }
}

function bucketUrl({
  bucket,
  endpoint,
  region,
  pathStyle,
}: StorageSettings): URL {
  if (bucket === undefined) {
    throw new Error('The s3 storage backend needs a bucket.');
  }
  const url = new URL(endpoint ?? `https://s3.${region}.amazonaws.com`);
  if (pathStyle ?? (endpoint !== undefined || bucket.includes('.'))) {
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${bucket}`;
  } else {
    url.host = `${bucket}.${url.host}`;
  }
  return url;
}

function configured({
  accessKeyId,
  secretAccessKey,
  sessionToken,
}: StorageSettings): CredentialsProvider {
  if (accessKeyId === undefined || secretAccessKey === undefined) {
    throw new Error(
      'The s3 storage backend needs accessKeyId and secretAccessKey, or provideStorage({ credentials }).',
    );
  }
  return () =>
    Promise.resolve({
      accessKeyId,
      secretAccessKey: secretAccessKey.reveal(),
      sessionToken: sessionToken?.reveal(),
    });
}

export function refusal(xml: string, { status }: Response): StorageError {
  const code = textOf(xml, 'Code') ?? `Http${status}`;
  const message = textOf(xml, 'Message') ?? 'no reason given';
  return new StorageError(`The storage service answered ${code}: ${message}`, {
    code,
    status,
  });
}

function isTemporary(error: unknown): boolean {
  return (
    error instanceof StorageError &&
    (error.status === undefined ||
      error.status === 429 ||
      error.status >= 500 ||
      error.code === 'RequestTimeout')
  );
}
