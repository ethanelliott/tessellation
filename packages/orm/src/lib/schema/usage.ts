import type { CommandOptions } from './command.js';

export const SCHEMA = 'src/schema.ts';

export function usage({
  program,
  section,
  existing,
  introspect,
}: CommandOptions): string {
  return [
    `Usage: ${program} generate <name> [--schema <module>] [--url <url>]`,
    ...(existing === undefined
      ? []
      : [
          `       ${program} generate <name> [--schema <module>] --baseline --url <url>`,
        ]),
    `       ${program} check [--schema <module>] [--url <url>]`,
    ...(introspect === undefined
      ? []
      : [`       ${program} check [--schema <module>] --database <database>`]),
    `       ${program} index`,
    `       ${program} migrate [--database <database>]`,
    `       ${program} status [--database <database>]`,
    `       ${program} rollback [--database <database>] [--steps <n>]`,
    '',
    `The tables are those that ${SCHEMA} exports; --schema names another module.`,
    '',
    'generate  writes a migration from the migrations so far to the tables the module exports',
    ...(existing === undefined
      ? []
      : [
          '          with --baseline, the first one, from the tables as they are at --url',
        ]),
    'check     exits 1 when the migrations do not produce the tables the module exports',
    ...(introspect === undefined
      ? []
      : [
          '          with --database, when that database does not have them; it is only read',
        ]),
    'index     writes index.ts in the migrations directory, which exports all of them',
    '          for a program that is compiled; generate then keeps it up to date',
    'migrate   applies the pending migrations to the database',
    'status    lists each migration and whether it is applied',
    'rollback  runs the down steps of the last migrations applied to the database',
    '',
    `The migrations directory and the database come from the "${section}" section`,
    "of the application's config files; --config <section> names another one.",
    '--migrations <directory> and --database <database> override them.',
    '--url names a scratch database for generate and check.',
  ].join('\n');
}
