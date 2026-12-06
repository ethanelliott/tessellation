import { inject } from '@tessellation/core';
import { apiKeyAuth, type AuthStrategy } from '@tessellation/http';

import { AuthConfig } from './config.ts';

export function apiKeys(): AuthStrategy {
  return apiKeyAuth({ keys: inject(AuthConfig).apiKeys });
}
