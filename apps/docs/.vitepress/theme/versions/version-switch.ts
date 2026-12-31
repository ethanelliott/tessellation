import { useData } from 'vitepress';
import {
  computed,
  type ComputedRef,
  defineComponent,
  h,
  type VNode,
} from 'vue';

import { pagePath, type Versions } from './versions.ts';

export interface VersionedTheme {
  readonly isReleased: boolean;
  readonly versions: Versions | undefined;
}

interface CurrentVersion {
  readonly isReleased: boolean;
  readonly links: Versions | undefined;
}

function useVersions(): ComputedRef<CurrentVersion> {
  const { theme, page } = useData<VersionedTheme>();
  return computed(() => {
    const { isReleased, versions } = theme.value;
    const { isNotFound, relativePath } = page.value;
    const path = isNotFound === true ? '' : pagePath(relativePath);
    return {
      isReleased,
      links: versions && {
        latest: `${versions.latest}${path}`,
        next: `${versions.next}${path}`,
      },
    };
  });
}

function versionLink(text: string, href: string, isCurrent = false): VNode {
  return h(
    'a',
    { href, target: '_self', 'aria-current': isCurrent ? 'true' : undefined },
    text,
  );
}

export const VersionSwitch = defineComponent({
  props: { screenMenu: Boolean },
  setup(props) {
    const current = useVersions();
    return () => {
      const { isReleased, links } = current.value;
      return (
        links &&
        h(
          'div',
          {
            class: ['version-switch', { 'in-screen': props.screenMenu }],
            role: 'group',
            'aria-label': 'Version of these docs',
          },
          [
            versionLink('Latest', links.latest, isReleased),
            versionLink('Next', links.next, !isReleased),
          ],
        )
      );
    };
  },
});

export const NextVersion = defineComponent({
  setup() {
    const current = useVersions();
    return () => {
      const { isReleased, links } = current.value;
      return isReleased
        ? null
        : h('p', { class: 'next-version' }, [
            'These docs are for the next version. ',
            links && versionLink('Read the latest', links.latest),
          ]);
    };
  },
});
