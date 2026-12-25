#!/usr/bin/env node
import { runSchemaCli } from '@tessellation/orm/dialect';

import { oracleCommand } from '../lib/orm/command.js';

await runSchemaCli(oracleCommand());
