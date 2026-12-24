import { parseArgs } from 'node:util';

import { UsageError } from '../usage-error.js';
import { generate, type GenerateOptions } from './generate.js';

const KINDS: readonly GenerateOptions['kind'][] = [
  'resource',
  'table',
  'routes',
];

export function runGenerate(args: readonly string[]): number {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    allowNegative: true,
    options: {
      singular: { type: 'string' },
      migration: { type: 'boolean', default: true },
    },
  });
  const [given, name, ...fields] = positionals;
  const kind = KINDS.find((known) => known === given);
  if (kind === undefined || positionals.length < 2) {
    throw new UsageError(
      `generate takes ${KINDS.join(', ')}, and then a name.`,
    );
  }
  const { created, changed, remaining } = generate({
    kind,
    name,
    fields,
    migration: values.migration,
    ...(values.singular === undefined ? {} : { singular: values.singular }),
  });
  process.stdout.write(
    [
      ...created.map((path) => `Wrote ${path}`),
      ...changed.map((path) => `Changed ${path}`),
      ...(remaining.length === 0 ? [] : ['', 'Left to do:']),
      ...remaining.map((step) => `  ${step}`),
      '',
    ].join('\n'),
  );
  return 0;
}
