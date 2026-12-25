import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue';

import { animateMesh } from './animation.ts';

export const MeshBackground = defineComponent({
  setup() {
    const canvas = ref<HTMLCanvasElement>();
    let stop: (() => void) | undefined;
    onMounted(() => {
      stop = canvas.value && animateMesh(canvas.value);
    });
    onBeforeUnmount(() => stop?.());
    return () =>
      h('div', { class: 'mesh', 'aria-hidden': 'true' }, [
        h('canvas', { ref: canvas }),
      ]);
  },
});
