import { settings } from '@tessellation/core';

import type { UploadBody } from './upload.js';

/** The largest request body, for a route or a group. */
export interface BodyLimitOption {
  /** The largest request body accepted, such as `"64mb"`. Defaults to what the enclosing group says, or `http.bodyLimit`. */
  bodyLimit?: settings.Size;
}

export function ownBodyLimit(
  { bodyLimit }: BodyLimitOption,
  where: string,
): number | undefined {
  return bodyLimit === undefined
    ? undefined
    : settings.toBytes(bodyLimit, `bodyLimit of ${where}`);
}

export function checkUploadLimit(
  { bodyLimit }: BodyLimitOption,
  upload: UploadBody | undefined,
  where: string,
): void {
  if (bodyLimit !== undefined && upload?.limit !== undefined) {
    throw new Error(
      `${where} has two limits for its body: leave out bodyLimit, or the limit of upload().`,
    );
  }
}
