import type { Logger } from '@tessellation/core';

import type { HttpSettings } from './config.js';
import type { CorsPolicy } from './cors.js';

export function warnAboutSettings(
  { errors }: HttpSettings,
  policies: readonly CorsPolicy[],
  log: Logger,
): void {
  for (const { name } of policies.filter(
    (cors) => cors.allowsAnyOriginWithCredentials,
  )) {
    log.warn(
      "CORS allows any origin with credentials: any website can send requests with your users' cookies. List the allowed origins instead.",
      { setting: name },
    );
  }
  if (errors.exposeInternal) {
    log.warn(
      'Error responses list internal causes (http.errors.exposeInternal); do not enable this in production.',
    );
  }
  if (errors.stack) {
    log.warn(
      'Error responses include stack traces (http.errors.stack); do not enable this in production.',
    );
  }
}
