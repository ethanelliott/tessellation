import { badRequest, HttpError } from '../errors.js';
import type { HttpRequest } from '../request.js';

export const TUS_VERSION = '1.0.0';
export const PATCH_TYPE = 'application/offset+octet-stream';

export function checkVersion({ headers }: HttpRequest): void {
  const asked = headers['tus-resumable'];
  if (asked !== TUS_VERSION) {
    throw new HttpError(
      412,
      `Resumable uploads follow version ${TUS_VERSION} of the tus protocol. Send it in Tus-Resumable.`,
      { headers: { 'tus-version': TUS_VERSION } },
    );
  }
}

export function numberFrom({ headers }: HttpRequest, name: string): number {
  const text = headers[name.toLowerCase()] ?? '';
  const value = /^\d{1,15}$/.test(text) ? Number(text) : undefined;
  if (value === undefined) {
    throw badRequest(`${name} has to be a number of bytes.`);
  }
  return value;
}

export function metadataFrom({ headers }: HttpRequest): Record<string, string> {
  const text = headers['upload-metadata']?.trim() ?? '';
  return Object.fromEntries(
    text === ''
      ? []
      : text.split(',').map((pair) => {
          const [name, value = ''] = pair.trim().split(' ');
          return [name, Buffer.from(value, 'base64').toString()] as const;
        }),
  );
}

export function metadataText(
  metadata: Readonly<Record<string, string>>,
): Record<string, string> {
  const pairs = Object.entries(metadata).map(([name, value]) =>
    `${name} ${Buffer.from(value).toString('base64')}`.trim(),
  );
  return pairs.length === 0 ? {} : { 'upload-metadata': pairs.join(',') };
}
