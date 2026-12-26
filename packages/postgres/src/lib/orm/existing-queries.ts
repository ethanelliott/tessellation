import type { SqlQuery } from '@tessellation/orm';

import { sql } from '../sql.js';

export function tablesQuery(): SqlQuery {
  return sql`select c.relname as name, c.relkind = 'p' as partitioned, c.relispartition as partition,
      exists (select from pg_inherits i where i.inhrelid = c.oid) and not c.relispartition as inherits,
      c.relrowsecurity as secured,
      array(select t.tgname::text from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal order by 1) as triggers
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relkind in ('r', 'p')
      and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
    order by c.relname`;
}

function chosen(names: readonly string[]): SqlQuery {
  return sql`(select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = current_schema() and c.relkind in ('r', 'p') and c.relname = any(${names}::text[]))`;
}

export function columnsQuery(names: readonly string[]): SqlQuery {
  return sql`select c.relname as "table", a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
      a.attnotnull as required, pg_get_expr(d.adbin, d.adrelid) as expression,
      a.attidentity as identity, a.attgenerated as generated,
      case when a.attcollation <> t.typcollation then quote_ident(o.collname) end as collation
    from ${chosen(names)} c
    join pg_attribute a on a.attrelid = c.oid
    join pg_type t on t.oid = a.atttypid
    left join pg_collation o on o.oid = a.attcollation
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attnum > 0 and not a.attisdropped
    order by c.relname, a.attnum`;
}

export function constraintsQuery(names: readonly string[]): SqlQuery {
  return sql`select c.relname as "table", con.conname as name, con.contype as type,
      pg_get_constraintdef(con.oid, true) as definition, f.relname as target,
      f.oid is null or f.oid in (select t.oid from ${chosen(names)} t) as included
    from pg_constraint con
    join ${chosen(names)} c on c.oid = con.conrelid
    left join pg_class f on f.oid = nullif(con.confrelid, 0)
    where con.contype in ('p', 'u', 'x', 'c', 'f') and con.conparentid = 0
    order by c.relname, array_position(array['p', 'u', 'x', 'c', 'f'], con.contype::text), con.conname`;
}

export function indexesQuery(names: readonly string[]): SqlQuery {
  return sql`select pg_get_indexdef(x.indexrelid, 0, true) as definition
    from pg_index x
    join ${chosen(names)} c on c.oid = x.indrelid
    join pg_class i on i.oid = x.indexrelid
    where not i.relispartition
      and not exists (select from pg_constraint con where con.conindid = x.indexrelid and con.contype in ('p', 'u', 'x'))
    order by c.relname, i.relname`;
}

export function sequencesQuery(names: readonly string[]): SqlQuery {
  return sql`with used as (
      select d.objid as sequence, c.relname as "table", a.attname as "column", d.deptype as type
      from pg_depend d
      join ${chosen(names)} c on c.oid = d.refobjid
      join pg_attribute a on a.attrelid = c.oid and a.attnum = d.refobjsubid
      where d.classid = 'pg_class'::regclass and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
      union
      select d.refobjid, null, null, 'n'
      from pg_depend d
      join pg_attrdef e on e.oid = d.objid
      join ${chosen(names)} c on c.oid = e.adrelid
      where d.classid = 'pg_attrdef'::regclass and d.refclassid = 'pg_class'::regclass
    )
    select quote_ident(i.relname) as name, u."table", u."column", u.type = 'i' as identity,
      format_type(s.seqtypid, null) as type, s.seqstart::text as start, s.seqincrement::text as increment,
      s.seqmin::text as min, s.seqmax::text as max, s.seqcache::text as cache, s.seqcycle as cycle
    from pg_sequence s
    join pg_class i on i.oid = s.seqrelid
    join (select distinct on (sequence) * from used order by sequence, "column" nulls last) u on u.sequence = s.seqrelid
    order by i.relname`;
}

function usedTypes(names: readonly string[]): SqlQuery {
  return sql`used_types as (
      select distinct coalesce(e.oid, t.oid) as oid
      from pg_attribute a
      join ${chosen(names)} c on c.oid = a.attrelid
      join pg_type t on t.oid = a.atttypid
      left join pg_type e on e.oid = t.typelem and e.typarray = t.oid
      where a.attnum > 0 and not a.attisdropped
      union
      select d.typbasetype from used_types u join pg_type d on d.oid = u.oid where d.typtype = 'd'
    ), members as (
      select classid, objid, refobjid as extension from pg_depend
      where deptype = 'e' and refclassid = 'pg_extension'::regclass
    )`;
}

export function typesQuery(names: readonly string[]): SqlQuery {
  return sql`with recursive ${usedTypes(names)}
    select format_type(t.oid, null) as name, t.typtype as type,
      array(select e.enumlabel::text from pg_enum e where e.enumtypid = t.oid order by e.enumsortorder) as labels,
      format_type(nullif(t.typbasetype, 0), t.typtypmod) as base, t.typnotnull as required, t.typdefault as expression,
      array(select 'constraint ' || quote_ident(con.conname) || ' ' || pg_get_constraintdef(con.oid, true)
        from pg_constraint con where con.contypid = t.oid and con.contype = 'c' order by con.conname) as checks
    from used_types u
    join pg_type t on t.oid = u.oid
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname <> 'pg_catalog'
      and not exists (select from members m where m.classid = 'pg_type'::regclass and m.objid = t.oid)
    order by t.typtype = 'd', t.oid`;
}

export function dependenciesQuery(names: readonly string[]): SqlQuery {
  return sql`with recursive ${usedTypes(names)}, parts as (
      select 'pg_class'::regclass as classid, oid as objid from ${chosen(names)} c
      union select 'pg_class'::regclass, x.indexrelid from pg_index x join ${chosen(names)} c on c.oid = x.indrelid
      union select 'pg_attrdef'::regclass, d.oid from pg_attrdef d join ${chosen(names)} c on c.oid = d.adrelid
      union select 'pg_constraint'::regclass, con.oid from pg_constraint con join ${chosen(names)} c on c.oid = con.conrelid
    ), needed as (
      select d.refclassid as classid, d.refobjid as objid from pg_depend d
        join parts p on p.classid = d.classid and p.objid = d.objid
      union select 'pg_type'::regclass, oid from used_types
    )
    select distinct 'extension' as kind, e.extname::text as name,
      case when s.nspname <> current_schema() then s.nspname::text end as schema
    from needed d
    join members m on m.classid = d.classid and m.objid = d.objid
    join pg_extension e on e.oid = m.extension
    join pg_namespace s on s.oid = e.extnamespace
    union
    select 'function', f.oid::regprocedure::text, null
    from needed d
    join pg_proc f on d.classid = 'pg_proc'::regclass and f.oid = d.objid
    join pg_namespace s on s.oid = f.pronamespace
    where s.nspname <> 'pg_catalog'
      and not exists (select from members m where m.classid = d.classid and m.objid = d.objid)
    order by 1, 2`;
}
