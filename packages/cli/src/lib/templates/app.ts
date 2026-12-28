import { importOf } from '../generate/edit-source.js';

export interface AppParts {
  readonly name: string;
  readonly dialect: string;
  readonly accounts: boolean;
  readonly admin: boolean;
  readonly jobs: boolean;
}

type Line = readonly [wanted: boolean, text: string];

function chosen(lines: readonly Line[]): string[] {
  return lines.filter(([wanted]) => wanted).map(([, text]) => text);
}

export function notesApp(parts: AppParts): string {
  const { dialect, accounts, admin, jobs } = parts;
  const packages = [
    importOf('@tessellation/core', [
      'defineApplication',
      ...chosen([[accounts, 'provideEncryption']]),
      'provideObservability',
    ]),
    importOf('@tessellation/http', [
      ...chosen([
        [accounts, 'provideAuth'],
        [accounts, 'routes'],
        [accounts, 'sessionAuth'],
        [accounts, 'staticFiles'],
      ]),
      'provideHttp',
      'provideRoutes',
    ]),
    importOf('@tessellation/http/dashboard', ['provideDashboard']),
    ...chosen([[accounts, importOf('@tessellation/mail', ['provideMail'])]]),
    importOf(`@tessellation/${dialect}`, ['provideDatabase']),
  ];
  const own = chosen([
    [accounts, importOf('./account-pages.ts', ['accountPages'])],
    [accounts, importOf('./accounts.ts', ['memberRoutes'])],
    [admin, importOf('./admin.ts', ['adminSite', 'makeAdmin'])],
    [jobs, importOf('./jobs.ts', ['jobProviders'])],
    [true, importOf('./note-routes.ts', ['noteRoutes'])],
    [true, importOf('./schema.ts', accounts ? ['notes', 'users'] : ['notes'])],
  ]);
  return `${statements(packages)}
${statements(own)}
${accounts ? API : ''}export const app = defineApplication({
  name: '${parts.name}',
  providers: [
${providers(parts)
  .map((line) => `    ${line},\n`)
  .join('')}  ],
});
`;
}

const API = `const api = routes('/api', () => [memberRoutes, noteRoutes]);

`;

function providers({ accounts, admin, jobs }: AppParts): string[] {
  return chosen([
    [true, 'provideObservability()'],
    [accounts, 'provideEncryption()'],
    [
      true,
      `provideDatabase({ tables: [${accounts ? 'users, notes' : 'notes'}] })`,
    ],
    [accounts, 'provideMail()'],
    [jobs, '...jobProviders()'],
    [accounts, 'provideAuth(sessionAuth())'],
    [accounts, siteRoutes(admin)],
    [!accounts, 'provideRoutes(noteRoutes)'],
    [admin, 'makeAdmin'],
    [true, 'provideDashboard()'],
    [true, accounts ? 'provideHttp()' : "provideHttp({ prefix: '/api' })"],
  ]);
}

function siteRoutes(admin: boolean): string {
  return `provideRoutes(
      api,
      accountPages,${admin ? '\n      adminSite,' : ''}
      staticFiles('/assets', { root: 'assets', maxAge: '1h' }),
    )`;
}

function statements(imports: readonly string[]): string {
  return imports.map((statement) => `${statement};\n`).join('');
}
