#!/usr/bin/env node
import { runSchemaCommand } from '@tessellation/orm/dialect';

import { postgresCommand } from '../lib/orm/command.js';

process.exitCode = await runSchemaCommand(
  process.argv.slice(2),
  postgresCommand(),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
  },
);
