#!/usr/bin/env node
import { runSchemaCli } from '@tessellation/orm/dialect';

import { postgresCommand } from '../lib/orm/command.js';

await runSchemaCli(postgresCommand());
