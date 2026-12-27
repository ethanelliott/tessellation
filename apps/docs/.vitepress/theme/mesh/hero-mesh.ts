import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue';

import { animateMesh } from './animation.ts';

export const HeroMesh = defineComponent({
  setup() {
    const canvas = ref<HTMLCanvasElement>();
    const isStill = ref(false);
    let stop: (() => void) | undefined;
    onMounted(() => {
      stop =
        canvas.value &&
        animateMesh(canvas.value, () => {
          isStill.value = true;
        });
    });
    onBeforeUnmount(() => stop?.());
    return () =>
      h(
        'div',
        { class: ['mesh', { still: isStill.value }], 'aria-hidden': 'true' },
        [h('canvas', { ref: canvas })],
      );
  },
});
