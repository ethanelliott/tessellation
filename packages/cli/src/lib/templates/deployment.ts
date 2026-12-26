export const DOCKERIGNORE = `.env
.env.*
.git
.github
coverage
data
node_modules
**/*.spec.ts
`;

export const DOCKERFILE = `FROM __BASE__ AS deps
WORKDIR /app
COPY package.json __LOCK__ ./
RUN __INSTALL__

FROM node:26-slim
ENV NODE_ENV=production \\
    TESSELLATION_PROFILES=prod__DATA_ENV__
WORKDIR /app
__DATA_VOLUME__COPY --from=deps --chown=node:node /app/node_modules node_modules
COPY --chown=node:node . .
USER node
EXPOSE 3000 8081
CMD ["node", "--enable-source-maps", "src/main.ts"]
`;

export const DATA_ENV = ` \\
    DATA_DIR=/data`;

export const DATA_VOLUME = `RUN mkdir /data && chown node:node /data
VOLUME /data
`;

export const CI = `name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  test:
    runs-on: ubuntu-latest
__SERVICES__    steps:
      - uses: actions/checkout@v5
__SETUP__      - uses: actions/setup-node@v5
        with:
          node-version: 26
__CACHE__      - run: __CI_INSTALL__
      - run: __RUN__ typecheck
__CHECK__      - run: __RUN__ test
      - run: __EXEC__ tessellation doctor

  image:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: docker build .
`;

export const POSTGRES_SERVICES = `    services:
      postgres:
        image: postgres:18-alpine
        env:
          POSTGRES_PASSWORD: postgres
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready --host 127.0.0.1"
          --health-interval 2s
          --health-retries 15
    env:
      DATABASE_URL: postgres://postgres:postgres@localhost:5432/postgres
`;

export const ORACLE_SERVICES = `    services:
      oracle:
        image: gvenzl/oracle-free:23-slim-faststart
        env:
          ORACLE_PASSWORD: oracle
          APP_USER: app
          APP_USER_PASSWORD: app
        ports:
          - 1521:1521
        options: >-
          --health-cmd healthcheck.sh
          --health-interval 5s
          --health-retries 30
    env:
      DATABASE_URL: oracle://app:app@localhost:1521/FREEPDB1
      ORACLE_SCRATCH_URL: oracle://system:oracle@localhost:1521/FREEPDB1
`;

export interface PackageManager {
  readonly base: string;
  readonly lock: string;
  readonly install: string;
  readonly setup: string;
  readonly cache: string;
  readonly ciInstall: string;
  readonly files?: Readonly<Record<string, string>>;
}

const NODE = 'node:26-slim';

const PNPM_WORKSPACE = `blockExoticSubdeps: false
allowBuilds:
  '@scarf/scarf': false
`;

const NPM: PackageManager = {
  base: NODE,
  lock: 'package-lock.json',
  install: 'npm ci --omit=dev',
  setup: '',
  cache: '          cache: npm\n',
  ciInstall: 'npm ci',
};

const PACKAGE_MANAGERS: Readonly<Record<string, PackageManager>> = {
  npm: NPM,
  pnpm: {
    base: NODE,
    lock: 'pnpm-lock.yaml pnpm-workspace.yaml',
    files: { 'pnpm-workspace.yaml': PNPM_WORKSPACE },
    install:
      'npm install --global pnpm && pnpm install --prod --frozen-lockfile',
    setup: `      - uses: pnpm/action-setup@v4
        with:
          version: latest
`,
    cache: '          cache: pnpm\n',
    ciInstall: 'pnpm install --frozen-lockfile',
  },
  yarn: {
    base: NODE,
    lock: 'yarn.lock',
    install:
      'npm install --global yarn && yarn install --production --frozen-lockfile',
    setup: '      - run: npm install --global yarn\n',
    cache: '',
    ciInstall: 'yarn install --frozen-lockfile',
  },
  bun: {
    base: 'oven/bun:1-slim',
    lock: 'bun.lock',
    install: 'bun install --production --frozen-lockfile',
    setup: '      - uses: oven-sh/setup-bun@v2\n',
    cache: '',
    ciInstall: 'bun install --frozen-lockfile',
  },
};

export function packageManager(name: string): PackageManager {
  return PACKAGE_MANAGERS[name] ?? NPM;
}
