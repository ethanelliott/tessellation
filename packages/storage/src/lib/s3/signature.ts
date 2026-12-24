import { createHmac, hash } from 'node:crypto';

/** Credentials for S3, as the AWS SDK's credential providers return them. */
export interface S3Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string | undefined;
  /** When to ask for new ones. */
  readonly expiration?: Date | undefined;
}

export interface Signer {
  readonly credentials: S3Credentials;
  readonly region: string;
  readonly now: Date;
}

export interface Unsigned {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
}

const ALGORITHM = 'AWS4-HMAC-SHA256';

export function signedHeaders(
  { method, url, headers }: Unsigned,
  body: Uint8Array | undefined,
  signer: Signer,
): Record<string, string> {
  const { credentials, now } = signer;
  const payload = hash('sha256', body ?? '');
  const all: Record<string, string> = {
    ...headers,
    'x-amz-content-sha256': payload,
    'x-amz-date': timestamp(now),
    ...(credentials.sessionToken === undefined
      ? {}
      : { 'x-amz-security-token': credentials.sessionToken }),
  };
  const { names, signature } = signed(
    { method, url, headers: { ...all, host: url.host } },
    payload,
    signer,
  );
  return {
    ...all,
    authorization: `${ALGORITHM} Credential=${credentials.accessKeyId}/${scope(signer)}, SignedHeaders=${names}, Signature=${signature}`,
  };
}

export function presignedUrl(
  { method, url, headers }: Unsigned,
  expiresIn: number,
  signer: Signer,
): URL {
  const { credentials, now } = signer;
  const all = { ...headers, host: url.host };
  const result = withQuery(url, {
    'X-Amz-Algorithm': ALGORITHM,
    'X-Amz-Credential': `${credentials.accessKeyId}/${scope(signer)}`,
    'X-Amz-Date': timestamp(now),
    'X-Amz-Expires': String(expiresIn),
    'X-Amz-SignedHeaders': headerNames(all).join(';'),
    ...(credentials.sessionToken === undefined
      ? {}
      : { 'X-Amz-Security-Token': credentials.sessionToken }),
  });
  const { signature } = signed(
    { method, url: result, headers: all },
    'UNSIGNED-PAYLOAD',
    signer,
  );
  return withQuery(result, { 'X-Amz-Signature': signature });
}

export function withQuery(
  url: URL,
  query: Readonly<Record<string, string>>,
): URL {
  const result = new URL(url);
  const added = Object.entries(query).map(
    ([name, value]) => `${encode(name)}=${encode(value)}`,
  );
  const present = url.search === '' ? [] : url.search.slice(1).split('&');
  result.search = [...present, ...added].sort().join('&');
  return result;
}

export function encode(text: string): string {
  return encodeURIComponent(text).replaceAll(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function signed(
  { method, url, headers }: Unsigned,
  payload: string,
  signer: Signer,
): { names: string; signature: string } {
  const names = headerNames(headers);
  const lines = names.map(
    (name) =>
      `${name}:${(headers[name] ?? '').trim().replaceAll(/ +/g, ' ')}\n`,
  );
  const request = [
    method,
    url.pathname,
    url.search.slice(1),
    lines.join(''),
    names.join(';'),
    payload,
  ].join('\n');
  const text = [
    ALGORITHM,
    timestamp(signer.now),
    scope(signer),
    hash('sha256', request),
  ].join('\n');
  const { secretAccessKey } = signer.credentials;
  const key = [date(signer.now), signer.region, 's3', 'aws4_request'].reduce(
    (secret: Buffer, part) => hmac(secret, part),
    Buffer.from(`AWS4${secretAccessKey}`),
  );
  return { names: names.join(';'), signature: hmac(key, text).toString('hex') };
}

function headerNames(headers: Readonly<Record<string, string>>): string[] {
  return Object.keys(headers).sort();
}

function scope({ now, region }: Signer): string {
  return `${date(now)}/${region}/s3/aws4_request`;
}

function timestamp(now: Date): string {
  return now.toISOString().replaceAll(/[:-]|\.\d+/g, '');
}

function date(now: Date): string {
  return timestamp(now).slice(0, 8);
}

function hmac(key: Buffer, text: string): Buffer {
  return createHmac('sha256', key).update(text).digest();
}
