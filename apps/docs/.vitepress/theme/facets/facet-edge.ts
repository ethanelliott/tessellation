import { defineComponent, h } from 'vue';

import { facetsOf } from './facets.ts';

const WIDTH = 1440;
const HEIGHT = 220;
const CELL = 74;

function pathsOf(index: number): string {
  return facetsOf({ width: WIDTH, height: HEIGHT, cell: CELL, index })
    .map(
      ({ points, blend }) =>
        `<path d="M${points}z" style="--blend:${blend}%"/>`,
    )
    .join('');
}

export const FacetEdge = defineComponent({
  props: { index: { type: Number, required: true } },
  setup(props) {
    const paths = pathsOf(props.index);
    return () =>
      h('svg', {
        class: 'facet-edge',
        viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
        preserveAspectRatio: 'xMidYMid slice',
        'aria-hidden': 'true',
        innerHTML: paths,
      });
  },
});
