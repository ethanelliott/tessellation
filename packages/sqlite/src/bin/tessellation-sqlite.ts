#!/usr/bin/env node
import { runSchemaCli } from '@tessellation/orm/dialect';

import { sqliteCommand } from '../lib/orm/command.js';

await runSchemaCli(sqliteCommand());
