import { type Theme, useData } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import { defineComponent, h } from 'vue';

import { FacetEdge } from './facets/facet-edge.ts';
import { HeroMesh } from './mesh/hero-mesh.ts';
import '@fontsource-variable/jost/wght.css';

import './style.css';
import './home.css';

const NextVersion = defineComponent({
  setup() {
    const { theme } = useData<{ isReleased: boolean }>();
    return () =>
      theme.value.isReleased
        ? null
        : h(
            'p',
            { class: 'next-version' },
            'These docs are for the next version.',
          );
  },
});

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp: ({ app }) => {
    app.component('HeroMesh', HeroMesh);
    app.component('FacetEdge', FacetEdge);
  },
  Layout: () =>
    h(DefaultTheme.Layout, null, { 'layout-top': () => h(NextVersion) }),
};

export default theme;
