#!/usr/bin/env node
import { runSchemaCommand } from '@tessellation/orm/dialect';

import { sqliteCommand } from '../lib/orm/command.js';

process.exitCode = await runSchemaCommand(
  process.argv.slice(2),
  sqliteCommand(),
  {
    out: (line) => process.stdout.write(`${line}\n`),
    error: (line) => process.stderr.write(`${line}\n`),
  },
);
