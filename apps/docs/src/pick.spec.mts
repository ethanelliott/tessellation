import { describe, expect, it } from 'vitest';

import { pickFrom } from './pick.mts';

const CODE = `const notes = table({
  id: id(),
});

const all = routes((r) => [
  r.get('/', {
    handler: () => ({
      ok: true,
    }),
  }),
]);`;

describe('pickFrom', () => {
  it('takes the block that starts with the text', () => {
    expect(pickFrom(CODE, 'pick=table(')).toBe(
      'const notes = table({\n  id: id(),\n});',
    );
  });

  it('takes a block out of another, without its indentation', () => {
    expect(pickFrom(CODE, 'pick=r.get(')).toBe(
      "r.get('/', {\n  handler: () => ({\n    ok: true,\n  }),\n}),",
    );
  });

  it('keeps code that does not ask for a block', () => {
    expect(pickFrom(CODE, '')).toBe(CODE);
  });

  it('fails when the sample no longer has the block', () => {
    expect(() => pickFrom(CODE, 'pick=r.post(')).toThrow('r.post(');
  });
});
