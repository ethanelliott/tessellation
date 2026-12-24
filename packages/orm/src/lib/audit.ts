import { json, text, timestamp, uuid } from './columns.js';
import { index } from './indexes.js';
import type { Repository } from './repository.js';
import type { SqlQuery } from './sql.js';
import { type AnyTable, table } from './table.js';

/** An entry of the audit log, as `audit()` from `@tessellation/core` records it. */
export interface AuditEntry {
  readonly id: string;
  readonly at: Date;
  readonly action: string;
  readonly actor: { readonly id: string; readonly kind: string } | undefined;
  readonly target: { readonly type: string; readonly id: string } | undefined;
  readonly details: Readonly<Record<string, unknown>>;
  readonly requestId: string | undefined;
}

/** The table `auditStore()` writes to. Add it to the database's `tables`. */
export const auditTable = table(
  'audit_log',
  {
    id: uuid().primaryKey(),
    at: timestamp(),
    action: text(),
    actorId: text().nullable(),
    actorKind: text().nullable(),
    targetType: text().nullable(),
    targetId: text().nullable(),
    details: json<Readonly<Record<string, unknown>>>(),
    requestId: text().nullable(),
  },
  {
    indexes: (c) => [
      index(c.at),
      index(c.actorId, c.at),
      index(c.targetType, c.targetId, c.at),
    ],
  },
);

/**
 * Keeps the audit log in `auditTable`. Entries join the transaction that
 * `audit()` is called in.
 *
 * ```ts
 * provideAudit(() => auditStore(inject(Database)));
 * ```
 */
export function auditStore(db: {
  from: <T extends AnyTable>(table: T) => Repository<T, SqlQuery>;
}): { write: (entry: AuditEntry) => Promise<void> } {
  return {
    write: async ({ id, at, action, actor, target, details, requestId }) => {
      await db.from(auditTable).insert({
        id,
        at,
        action,
        actorId: actor?.id ?? null,
        actorKind: actor?.kind ?? null,
        targetType: target?.type ?? null,
        targetId: target?.id ?? null,
        details,
        requestId: requestId ?? null,
      });
    },
  };
}
