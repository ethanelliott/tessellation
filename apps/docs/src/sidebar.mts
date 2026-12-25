import type { DefaultTheme } from 'vitepress';

import { CONTENTS } from './contents.mts';
import type { EntryPoint } from './entry-points.mts';

export function guideSidebar(): DefaultTheme.SidebarItem[] {
  return CONTENTS.map(({ title, pages }, index) => ({
    text: title,
    collapsed: index > 0,
    items: pages.map((page) => ({ text: page.title, link: `/${page.path}` })),
  }));
}

export function referenceSidebar(
  entries: readonly EntryPoint[],
): DefaultTheme.SidebarItem[] {
  return [
    {
      text: 'API reference',
      link: '/api/',
      items: entries.map(({ path }) => ({ text: path, link: `/api/${path}/` })),
    },
  ];
}
