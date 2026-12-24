import { AsyncContext } from '../context/async-context.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { currentLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';

/** Who does something: a user, another service or a job. */
export interface Actor {
  readonly id: string;
  /** What kind of actor it is, such as `session`, `apiKey` or `job`. */
  readonly kind: string;
}

/** What something was done to. */
export interface AuditTarget {
  readonly type: string;
  readonly id: string;
}

/** One entry of the audit log. */
export interface AuditEvent {
  readonly id: string;
  readonly at: Date;
  /** What was done, such as `order.refunded`. */
  readonly action: string;
  /** Undefined when nobody is signed in. */
  readonly actor: Actor | undefined;
  readonly target: AuditTarget | undefined;
  readonly details: Readonly<Record<string, unknown>>;
  /** The HTTP request it was done in. */
  readonly requestId: string | undefined;
}

export interface AuditOptions {
  target?: AuditTarget;
  /** What else to keep, as JSON. Leave out passwords and other secrets. */
  details?: Readonly<Record<string, unknown>>;
  /** Who did it, when that is not the current actor: at sign-in, for example. */
  actor?: Actor;
}

/** Keeps the audit log. */
export interface AuditStore {
  write: (event: AuditEvent) => Promise<void>;
}

/** The store `audit()` writes to. Defaults to the application's log. */
export const AUDIT_STORE = new InjectionToken<AuditStore>('AUDIT_STORE', {
  factory: () => logStore(inject(Logger).child('audit')),
});

const CurrentActor = new AsyncContext<Actor>('actor');

/**
 * Runs `fn` with `actor` as the one `audit()` names. `provideAuth()` from
 * `@tessellation/http` does this for each authenticated request.
 *
 * ```ts
 * await withActor({ id: 'nightly-cleanup', kind: 'job' }, () => cleanUp());
 * ```
 */
export function withActor<R>(actor: Actor, fn: () => R): R {
  return CurrentActor.run(actor, fn);
}

/** Who the running code acts for, if anyone. */
export function currentActor(): Actor | undefined {
  return CurrentActor.get();
}

/**
 * Keeps the audit log in the store that `create` makes, in the injection
 * context, such as `auditStore()` from `@tessellation/orm`.
 *
 * ```ts
 * provideAudit(() => auditStore(inject(Database)));
 * ```
 */
export function provideAudit(create: () => AuditStore): Provider {
  return provide(AUDIT_STORE, { useFactory: create });
}

/**
 * Records that the current actor did something. Await it: when it cannot be
 * written it throws, and in a database transaction the change and its record
 * are kept together or not at all.
 *
 * ```ts
 * await db.transaction(async () => {
 *   await db.from(orders).update({ id }, { status: 'refunded' });
 *   await audit('order.refunded', {
 *     target: { type: 'order', id },
 *     details: { amount },
 *   });
 * });
 * ```
 */
export async function audit(
  action: string,
  { target, details = {}, actor = currentActor() }: AuditOptions = {},
): Promise<void> {
  const requestId = currentLogFields()?.['requestId'];
  await inject(AUDIT_STORE).write({
    id: crypto.randomUUID(),
    at: new Date(),
    action,
    actor,
    target,
    details,
    requestId: typeof requestId === 'string' ? requestId : undefined,
  });
}

function logStore(log: Logger): AuditStore {
  return {
    write: ({ action, id, at, actor, target, details }) => {
      log.info(action, { auditId: id, at, actor, target, details });
      return Promise.resolve();
    },
  };
}
