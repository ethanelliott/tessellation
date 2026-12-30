import pg from 'pg';

import { quote } from './columns.js';

const HAS_TABLES = `exists (select from pg_class c where c.relnamespace = n.oid and c.relkind in ('r', 'p'))`;
const AMONG_TABLES = `n.nspname <> 'pg_catalog' and ${HAS_TABLES}`;

const UNDEFINED_FUNCTION = '42883';
const UNDEFINED_OBJECT = '42704';

export async function extensionSchemas(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ name: string }>(
    `select distinct n.nspname as name from pg_extension e join pg_namespace n on n.oid = e.extnamespace
      where not ${HAS_TABLES}`,
  );
  return rows.map(({ name }) => quote(name));
}

export async function copyExtensionFunctions(
  pool: pg.Pool,
  schema: string,
): Promise<void> {
  const { rows } = await pool.query<{ statement: string }>(
    `select distinct on (p.proname, p.proargtypes) format('create function %s.%I(%s) returns %s language sql %s as %L',
        $1::text, p.proname, types.list, format_type(p.prorettype, null),
        case p.provolatile when 'i' then 'immutable' when 's' then 'stable' else 'volatile' end,
        format('select %I.%I(%s)', n.nspname, p.proname, types.parameters)) as statement
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_depend d on d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      join pg_type result on result.oid = p.prorettype
      cross join lateral (
        select coalesce(string_agg(format_type(t.oid, null), ', ' order by a.position), '') as list,
          coalesce(string_agg('$' || a.position, ', ' order by a.position), '') as parameters,
          coalesce(bool_or(t.typtype = 'p'), false) as pseudo
        from unnest(p.proargtypes) with ordinality as a(type, position) join pg_type t on t.oid = a.type
      ) types
      where p.prokind = 'f' and not p.proretset and p.provariadic = 0
        and result.typtype <> 'p' and not types.pseudo and ${AMONG_TABLES}`,
    [schema],
  );
  await pool.query(rows.map(({ statement }) => statement).join(';\n'));
}

export async function explainHidden(
  pool: pg.Pool,
  error: unknown,
): Promise<unknown> {
  if (!isUndefined(error)) {
    return error;
  }
  const { rows } = await pool.query<{ name: string }>(
    `select e.extname as name from pg_extension e join pg_namespace n on n.oid = e.extnamespace
      where ${AMONG_TABLES} order by e.extname`,
  );
  if (rows.length === 0) {
    return error;
  }
  const names = rows.map(({ name }) => name).join(', ');
  return new Error(
    `The migrations run in a schema of their own at --url, which can't see the types and operators of extensions installed among tables, here ${names}. Leave out --url, or name an empty database.`,
    { cause: error },
  );
}

function isUndefined(error: unknown): boolean {
  if (error instanceof pg.DatabaseError) {
    return error.code === UNDEFINED_FUNCTION || error.code === UNDEFINED_OBJECT;
  }
  return error instanceof Error && isUndefined(error.cause);
}
