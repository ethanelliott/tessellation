import { randomBytes } from 'node:crypto';

import {
  ACCOUNT_PAGES,
  ACCOUNT_SCRIPT,
  ACCOUNT_STYLE,
  ACCOUNTS,
  ADMIN,
  OWNED_ROUTES,
  OWNED_SCHEMA,
  OWNED_SPEC,
} from './accounts.js';
import { notesApp } from './app.js';
import {
  CI,
  DATA_ENV,
  DATA_VOLUME,
  DOCKERFILE,
  DOCKERIGNORE,
  packageManager,
} from './deployment.js';
import { type Dialect, DIALECTS } from './dialects.js';
import { fill } from './fill.js';
import {
  ADD_NOTE,
  ADD_NOTE_WITH_JOB,
  ADD_OWNED_NOTE,
  ADD_OWNED_NOTE_WITH_JOB,
  JOBS,
  MAILS_QUEUE,
  MAILS_WORKER,
} from './jobs.js';
import {
  ACCOUNTS_CONFIG,
  ACCOUNTS_DEV,
  ACCOUNTS_ENV_EXAMPLE,
  ACCOUNTS_PROD,
  ACCOUNTS_README,
  ADMIN_README,
  APPLICATION_YAML,
  DATABASE_README,
  DEV_YAML,
  GITIGNORE,
  JOBS_README,
  MAIN,
  PROD_YAML,
  PUBLIC_URL,
  README,
  TSCONFIG,
} from './project.js';
import {
  HELLO_APP,
  HELLO_ROUTES,
  HELLO_SPEC,
  NOTES_ROUTES,
  NOTES_SCHEMA,
  NOTES_SPEC,
} from './source.js';

export interface Application {
  readonly name: string;
  readonly dialect: Dialect | undefined;
  readonly accounts: boolean;
  readonly admin: boolean;
  readonly jobs: boolean;
  readonly packageManager: string;
}

type Files = Record<string, string>;

export function applicationFiles(app: Application): Files {
  return {
    'tsconfig.json': TSCONFIG,
    '.gitignore': GITIGNORE,
    'README.md': readme(app),
    ...configFiles(app),
    ...deploymentFiles(app),
    'src/main.ts': MAIN,
    ...(app.dialect === undefined
      ? helloFiles(app)
      : notesFiles(app, app.dialect)),
  };
}

function helloFiles({ name }: Application): Files {
  return {
    'src/app.ts': fill(HELLO_APP, { NAME: name }),
    'src/hello-routes.ts': HELLO_ROUTES,
    'src/app.spec.ts': HELLO_SPEC,
  };
}

function when(wanted: boolean, text: string): string {
  return wanted ? text : '';
}

const EXECUTORS: Files = { npm: 'npx', yarn: 'yarn', bun: 'bunx' };

export function runnerOf(name: string): string {
  return name === 'npm' || name === 'bun' ? `${name} run` : name;
}

function commands({ packageManager: name }: Application): Files {
  return {
    RUN: runnerOf(name),
    EXEC: EXECUTORS[name] ?? `${name} exec`,
    INSTALL: `${name} install`,
  };
}

function readme(app: Application): string {
  const { name, dialect, accounts, admin, jobs } = app;
  const values = { ...commands(app), NAME: name, DIALECT: dialect ?? '' };
  const image = name.replace(/^@[^/]*\//, '');
  const server = dialect === 'postgres' || dialect === 'oracle';
  return fill(README, {
    ...values,
    DATABASE_README:
      dialect === undefined
        ? ''
        : fill(DATABASE_README, {
            ...values,
            SCRATCH_README: DIALECTS[dialect].readme,
          }),
    ACCOUNTS_README: when(accounts, fill(ACCOUNTS_README, values)),
    ADMIN_README: when(admin, fill(ADMIN_README, values)),
    JOBS_README: when(jobs, JOBS_README),
    IMAGE: image,
    DOCKER_OPTIONS: when(dialect === 'sqlite', ` -v ${image}-data:/data`),
    SERVER_ENV: needed(server, accounts),
  });
}

function needed(server: boolean, accounts: boolean): string {
  const names = [
    ...(server ? ['`DATABASE_URL`'] : []),
    ...(accounts
      ? ['`PUBLIC_URL`', '`ENCRYPTION_KEY`', '`MAIL_URL`', '`MAIL_FROM`']
      : []),
  ];
  return names.length === 0
    ? ''
    : `Set these with \`-e\` or \`--env-file\`: ${names.join(', ')}.\n\n`;
}

function configFiles({ name, dialect, accounts }: Application): Files {
  const values = { NAME: name };
  return {
    'config/application.yaml': fill(APPLICATION_YAML, {
      ...values,
      PUBLIC_URL: when(accounts, PUBLIC_URL),
      DATABASE_CONFIG:
        dialect === undefined ? '' : fill(DIALECTS[dialect].config, values),
      ACCOUNTS_CONFIG: when(accounts, ACCOUNTS_CONFIG),
    }),
    'config/application-dev.yaml': `${DEV_YAML}${when(accounts, ACCOUNTS_DEV)}`,
    'config/application-prod.yaml': `${PROD_YAML}${when(accounts, ACCOUNTS_PROD)}`,
    ...(accounts
      ? {
          '.env': `ENCRYPTION_KEY=${randomBytes(32).toString('base64')}\n`,
          '.env.example': ACCOUNTS_ENV_EXAMPLE,
        }
      : {}),
  };
}

function deploymentFiles(app: Application): Files {
  const { dialect } = app;
  const manager = packageManager(app.packageManager);
  const sqlite = dialect === 'sqlite';
  const { RUN, EXEC } = commands(app);
  return {
    Dockerfile: fill(DOCKERFILE, {
      BASE: manager.base,
      LOCK: manager.lock,
      INSTALL: manager.install,
      DATA_ENV: when(sqlite, DATA_ENV),
      DATA_VOLUME: when(sqlite, DATA_VOLUME),
    }),
    '.dockerignore': DOCKERIGNORE,
    ...manager.files,
    '.github/workflows/ci.yml': fill(CI, {
      RUN,
      EXEC,
      SERVICES: dialect === undefined ? '' : DIALECTS[dialect].services,
      SETUP: manager.setup,
      CACHE: manager.cache,
      CI_INSTALL: manager.ciInstall,
      CHECK:
        dialect === undefined
          ? ''
          : `      - run: ${EXEC} tessellation db check${DIALECTS[dialect].checkOptions}\n`,
    }),
  };
}

function notesFiles(app: Application, dialect: Dialect): Files {
  const { name, accounts, admin, jobs } = app;
  const { migrations, specDatabase, specSkip } = DIALECTS[dialect];
  const values = {
    NAME: name,
    DIALECT: dialect,
    SPEC_DATABASE: specDatabase,
    SPEC_SKIP: specSkip,
    JOBS_IMPORT: when(jobs, "import { AddedNotes } from './jobs.ts';\n"),
    ADD_NOTE: addNote(accounts, jobs),
  };
  return {
    'src/app.ts': notesApp({ ...app, dialect }),
    ...(accounts
      ? {
          'src/schema.ts': OWNED_SCHEMA,
          'src/accounts.ts': accountsModule(values, jobs),
          'src/account-pages.ts': fill(ACCOUNT_PAGES, {
            ...values,
            ADMIN_LINK: when(admin, ' <a href="/admin">Admin</a>'),
          }),
          'src/note-routes.ts': fill(OWNED_ROUTES, values),
          'src/app.spec.ts': fill(OWNED_SPEC, values),
          'assets/account.js': ACCOUNT_SCRIPT,
          'assets/account.css': ACCOUNT_STYLE,
          'migrations/0001_create_users.ts': fill(migrations.users, values),
          'migrations/0002_create_notes.ts': fill(
            migrations.ownedNotes,
            values,
          ),
        }
      : {
          'src/schema.ts': NOTES_SCHEMA,
          'src/note-routes.ts': fill(NOTES_ROUTES, values),
          'src/app.spec.ts': fill(NOTES_SPEC, values),
          'migrations/0001_create_notes.ts': fill(migrations.notes, values),
        }),
    ...(admin ? { 'src/admin.ts': fill(ADMIN, values) } : {}),
    ...(jobs ? { 'src/jobs.ts': jobsModule(dialect, accounts) } : {}),
  };
}

function addNote(accounts: boolean, jobs: boolean): string {
  if (accounts) {
    return jobs ? ADD_OWNED_NOTE_WITH_JOB : ADD_OWNED_NOTE;
  }
  return jobs ? ADD_NOTE_WITH_JOB : ADD_NOTE;
}

function accountsModule(values: Files, jobs: boolean): string {
  return fill(ACCOUNTS, {
    ...values,
    STORED_MAIL_IMPORT: when(
      jobs,
      "import { storedMail } from '@tessellation/mail';\n",
    ),
    MAILS_IMPORT: when(jobs, "import { Mails } from './jobs.ts';\n"),
    DELIVER: when(
      jobs,
      '\n  deliver: (message) => inject(Mails).add(storedMail(message)),',
    ),
  });
}

function jobsModule(dialect: Dialect, accounts: boolean): string {
  const locks = dialect !== 'sqlite';
  return fill(JOBS, {
    DIALECT: dialect,
    JOB_PROVIDERS: locks ? 'provideJobLock, provideQueues' : 'provideQueues',
    JOB_LOCK: when(locks, '\n    provideJobLock(),'),
    EXCLUSIVE: when(locks, '\n      exclusive: true,'),
    MAIL_IMPORTS: when(
      accounts,
      "import { Mailer, type StoredMail } from '@tessellation/mail';\n",
    ),
    MAILS_QUEUE: when(accounts, MAILS_QUEUE),
    MAILS_WORKER: when(accounts, MAILS_WORKER),
  });
}
