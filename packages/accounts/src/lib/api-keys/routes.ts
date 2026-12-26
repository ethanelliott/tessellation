/* eslint-disable @typescript-eslint/explicit-function-return-type, @typescript-eslint/explicit-module-boundary-types -- the types list every route for createClient(), which only inference can write. */
import { inject } from '@tessellation/core';
import {
  authenticated,
  created,
  noContent,
  principal,
  rateLimit,
  type RateLimitOptions,
  routes,
} from '@tessellation/http';
import { z } from 'zod';

import type { ApiKeysToken } from './define.js';

/** Options of `apiKeyRoutes()`. */
export interface ApiKeyRoutesOptions {
  /**
   * Whose keys the request is about, such as the user's team. Check here
   * that the user may manage them. Defaults to the user's own.
   */
  ownerId?: () => string | Promise<string>;
  /** How often one address may call these routes. Defaults to 60 times a minute. */
  limit?: Pick<RateLimitOptions, 'limit' | 'window'>;
}

const Shown = z.object({
  id: z.string(),
  name: z.string(),
  hint: z.string().describe('The last characters of the key.'),
  scopes: z.array(z.string()).readonly(),
  createdAt: z.date(),
  expiresAt: z.date().nullable(),
  lastUsedAt: z.date().nullable(),
});

const Created = Shown.extend({
  key: z.string().describe('The key itself, which is not shown again.'),
});

/**
 * Routes under `/api-keys` for users to list, make and revoke their API keys.
 * They take no API keys themselves, so a stolen key can't make another.
 *
 * ```ts
 * provideRoutes(apiKeyRoutes(Keys));
 * ```
 */
export function apiKeyRoutes<Scope extends string>(
  token: ApiKeysToken<Scope>,
  { ownerId = () => principal().id, limit }: ApiKeyRoutesOptions = {},
) {
  const limited = rateLimit({
    name: 'api-keys',
    limit: 60,
    window: '1m',
    ...limit,
  });
  return routes(
    '/api-keys',
    { tags: ['API keys'], middleware: [limited, authenticated()] },
    (r) => [
      r.get('/', {
        summary: 'List your API keys',
        response: z.array(Shown),
        handler: async () => inject(token).list(await ownerId()),
      }),
      r.post('/', {
        summary: 'Make an API key',
        description: 'Answers with the key, which is not shown again.',
        body: newKeyBody(token.scopes),
        response: { 201: Created },
        handler: async ({ body }) =>
          created(await inject(token).create(await ownerId(), body)),
      }),
      r.delete('/:id', {
        summary: 'Revoke an API key',
        params: z.object({ id: z.uuid() }),
        handler: async ({ params }) => {
          await inject(token).revoke(await ownerId(), params.id);
          return noContent();
        },
      }),
    ],
  );
}

function newKeyBody<Scope extends string>(scopes: readonly Scope[]) {
  return z.object({
    name: z.string().trim().min(1).max(100),
    scopes: z
      .array(z.enum(scopes))
      .default([])
      .describe('What the key may do.'),
    expiresAt: z.coerce.date().optional().describe('When it stops working.'),
  });
}
