import { resolve } from 'node:path';

import { type DefaultTheme, defineConfig, type HeadConfig } from 'vitepress';

import { entryPoints } from '../src/entry-points.mts';
import { REPOSITORY } from '../src/links.mts';
import { pickBlock } from '../src/pick.mts';
import { guideSidebar, referenceSidebar } from '../src/sidebar.mts';
import type { VersionedTheme } from './theme/versions/version-switch.ts';
import { versionsAt } from './theme/versions/versions.ts';

const root = resolve(import.meta.dirname, '../../..');
const { DOCS_BASE = '/', DOCS_URL, DOCS_RELEASED } = process.env;
const isReleased = DOCS_RELEASED === 'true';

function searchable(markdown: string, path: string): string {
  return path.startsWith('api/')
    ? markdown.split(/\n(?:##|\|)/, 1).join('')
    : markdown;
}

const NOT_IN_SEARCH_ENGINES: HeadConfig = [
  'meta',
  { name: 'robots', content: 'noindex' },
];

type ThemeConfig = DefaultTheme.Config & VersionedTheme;

export default defineConfig<ThemeConfig>({
  title: 'Tessellation',
  description: 'A framework for building Node.js applications in TypeScript.',
  lang: 'en',
  base: DOCS_BASE,
  srcDir: 'pages',
  outDir: 'dist',
  cleanUrls: true,
  ignoreDeadLinks: 'localhostLinks',
  markdown: { codeTransformers: [pickBlock] },
  head: [
    [
      'link',
      { rel: 'icon', type: 'image/png', href: `${DOCS_BASE}favicon.png` },
    ],
    ...(isReleased ? [] : [NOT_IN_SEARCH_ENGINES]),
  ],
  ...(isReleased && DOCS_URL !== undefined
    ? { sitemap: { hostname: DOCS_URL } }
    : {}),
  transformPageData: ({ frontmatter, relativePath }) =>
    relativePath.startsWith('api/')
      ? { frontmatter: { ...frontmatter, editLink: false } }
      : undefined,
  themeConfig: {
    logo: '/logo.png',
    outline: [2, 3],
    externalLinkIcon: true,
    nav: [
      {
        text: 'Guide',
        link: '/getting-started',
        activeMatch: '^/(?!api/|cookbook).',
      },
      { text: 'Cookbook', link: '/cookbook' },
      { text: 'API', link: '/api/', activeMatch: '^/api/' },
      { text: 'Changelog', link: `${REPOSITORY}/blob/main/CHANGELOG.md` },
      { component: 'VersionSwitch' },
    ],
    sidebar: {
      '/': guideSidebar(),
      '/api/': referenceSidebar(entryPoints(root)),
    },
    socialLinks: [{ icon: 'github', link: REPOSITORY }],
    editLink: {
      pattern: ({ frontmatter }) =>
        `https://github.com/ethanelliott/tessellation/edit/main/${String(frontmatter['source'])}`,
      text: 'Edit this page on GitHub',
    },
    search: {
      provider: 'local',
      options: {
        miniSearch: {
          searchOptions: {
            boostDocument: (id: string) => (id.includes('/api/') ? 0.5 : 1),
          },
        },
        _render: (source, environment, markdown) =>
          markdown.render(
            searchable(source, environment.relativePath),
            environment,
          ),
      },
    },
    isReleased,
    versions:
      DOCS_URL === undefined ? undefined : versionsAt(DOCS_URL, isReleased),
  },
});
