#!/usr/bin/env node
import { runSchemaCommand } from '@tessellation/orm/dialect';

import { postgresSchema } from '../lib/orm/schema-dialect.js';
import { migratedSchema, rollbackAt } from '../lib/orm/scratch.js';

process.exitCode = await runSchemaCommand(
  process.argv.slice(2),
  {
    program: 'tessellation-postgres',
    dialect: postgresSchema,
    current: migratedSchema,
    rollback: rollbackAt,
  },
  {
    out: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
  },
);
