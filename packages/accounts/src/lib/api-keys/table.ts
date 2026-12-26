import { randomUUID } from 'node:crypto';

import {
  createdAt,
  index,
  json,
  type Row,
  table,
  text,
  timestamp,
  uuid,
} from '@tessellation/orm';

/** The table that `defineApiKeys()` keeps keys in. Add it to the database's `tables`. */
export const apiKeyTable = table(
  'api_keys',
  {
    id: uuid().primaryKey().defaultFn(randomUUID),
    ownerId: text(),
    name: text(),
    hash: text().unique(),
    hint: text(),
    scopes: json<readonly string[]>(),
    createdAt: createdAt(),
    expiresAt: timestamp().nullable(),
    lastUsedAt: timestamp().nullable(),
  },
  { indexes: (c) => [index(c.ownerId, c.createdAt)] },
);

export type StoredApiKey = Row<typeof apiKeyTable>;
