import { AsyncContext } from '../context/async-context.js';
import { withLogFields } from '../logging/log-context.js';

const ACROSS = Symbol('across tenants');

const CurrentTenant = new AsyncContext<string | typeof ACROSS>('tenant');

/**
 * Runs `fn` for a tenant: a customer whose data is kept apart from others'.
 * `tenancy()` from `@tessellation/http` does this for each request. Do it
 * yourself in a job, with the tenant's id in the job's data. Log records
 * inside have a `tenant` field.
 *
 * ```ts
 * provideWorker({
 *   queue: Invoices,
 *   run: ({ data }) => withTenant(data.tenantId, () => inject(Billing).run(data)),
 * });
 * ```
 */
export function withTenant<R>(id: string, fn: () => R): R {
  return CurrentTenant.run(id, () => withLogFields({ tenant: id }, fn));
}

/**
 * Runs `fn` for no tenant in particular, with the rows of all of them, such
 * as for a report on every customer.
 *
 * ```ts
 * const all = await acrossTenants(() => db.from(projects).count());
 * ```
 */
export function acrossTenants<R>(fn: () => R): R {
  return CurrentTenant.run(ACROSS, fn);
}

/** The id of the tenant that the running code is for. Throws when there is none. */
export function currentTenant(): string {
  const tenant = tenantScope();
  if (tenant === undefined) {
    throw new Error('acrossTenants() is for no tenant in particular.');
  }
  return tenant;
}

/**
 * The tenant to keep a table's rows to, for its `scopedTo()` column:
 * undefined inside `acrossTenants()`. Throws outside it and `withTenant()`,
 * so that code that forgets the tenant reads nothing.
 *
 * ```ts
 * const projects = table('projects', {
 *   id: id(),
 *   tenantId: text().scopedTo(tenantScope),
 *   name: text(),
 * });
 * ```
 */
export function tenantScope(): string | undefined {
  const tenant = CurrentTenant.get();
  if (tenant === undefined) {
    throw new Error(
      'This needs a tenant. Run it inside withTenant(), or acrossTenants() for all of them.',
    );
  }
  return tenant === ACROSS ? undefined : tenant;
}

export function tenantKey(): string | boolean {
  const tenant = CurrentTenant.get();
  return tenant === ACROSS || (tenant ?? false);
}
