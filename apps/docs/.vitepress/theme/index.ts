import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import { h } from 'vue';

import { FacetEdge } from './facets/facet-edge.ts';
import { HeroMesh } from './mesh/hero-mesh.ts';
import { NextVersion, VersionSwitch } from './versions/version-switch.ts';
import '@fontsource-variable/jost/wght.css';

import './style.css';
import './home.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp: ({ app }) => {
    app.component('HeroMesh', HeroMesh);
    app.component('FacetEdge', FacetEdge);
    app.component('VersionSwitch', VersionSwitch);
  },
  Layout: () =>
    h(DefaultTheme.Layout, null, { 'layout-top': () => h(NextVersion) }),
};

export default theme;
