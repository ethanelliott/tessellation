import { ORACLE_SERVICES, POSTGRES_SERVICES } from './deployment.js';
import {
  type MigrationTemplates,
  ORACLE_MIGRATIONS,
  POSTGRES_MIGRATIONS,
  SQLITE_MIGRATIONS,
} from './migrations.js';
import {
  ORACLE_CONFIG,
  ORACLE_README,
  POSTGRES_CONFIG,
  POSTGRES_README,
  SQLITE_CONFIG,
} from './project.js';
import {
  SERVER_SPEC_DATABASE,
  SERVER_SPEC_SKIP,
  SQLITE_SPEC_DATABASE,
} from './source.js';

export type Dialect = 'sqlite' | 'postgres' | 'oracle';

interface DialectTemplates {
  readonly config: string;
  readonly migrations: MigrationTemplates;
  readonly readme: string;
  readonly services: string;
  readonly checkOptions: string;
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
    migrations: SQLITE_MIGRATIONS,
    readme: '',
    services: '',
    checkOptions: '',
    specDatabase: SQLITE_SPEC_DATABASE,
    specSkip: '',
  },
  postgres: {
    ...server,
    config: POSTGRES_CONFIG,
    migrations: POSTGRES_MIGRATIONS,
    readme: POSTGRES_README,
    services: POSTGRES_SERVICES,
    checkOptions: ' --url "$DATABASE_URL"',
  },
  oracle: {
    ...server,
    config: ORACLE_CONFIG,
    migrations: ORACLE_MIGRATIONS,
    readme: ORACLE_README,
    services: ORACLE_SERVICES,
    checkOptions: '',
  },
};
