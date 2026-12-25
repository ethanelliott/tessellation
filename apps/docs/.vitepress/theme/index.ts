import { type Theme, useData } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import { defineComponent, h } from 'vue';

import { MeshBackground } from './mesh/mesh-background.ts';
import './style.css';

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
    app.component('MeshBackground', MeshBackground);
  },
  Layout: () =>
    h(DefaultTheme.Layout, null, { 'layout-top': () => h(NextVersion) }),
};

export default theme;
