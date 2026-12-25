import { ORACLE_CONFIG, POSTGRES_CONFIG, SQLITE_CONFIG } from './project.js';
import {
  ORACLE_MIGRATION,
  POSTGRES_MIGRATION,
  SERVER_SPEC_DATABASE,
  SERVER_SPEC_SKIP,
  SQLITE_MIGRATION,
  SQLITE_SPEC_DATABASE,
} from './source.js';

export type Dialect = 'sqlite' | 'postgres' | 'oracle';

interface DialectTemplates {
  readonly config: string;
  readonly migration: string;
  readonly specDatabase: string;
  readonly specSkip: string;
}

const server = {
  specDatabase: SERVER_SPEC_DATABASE,
  specSkip: SERVER_SPEC_SKIP,
};

export const DIALECTS: Readonly<Record<Dialect, DialectTemplates>> = {
  sqlite: {
    config: SQLITE_CONFIG,
    migration: SQLITE_MIGRATION,
    specDatabase: SQLITE_SPEC_DATABASE,
    specSkip: '',
  },
  postgres: {
    ...server,
    config: POSTGRES_CONFIG,
    migration: POSTGRES_MIGRATION,
  },
  oracle: { ...server, config: ORACLE_CONFIG, migration: ORACLE_MIGRATION },
};
