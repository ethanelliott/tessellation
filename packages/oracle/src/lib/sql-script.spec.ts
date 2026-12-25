import { describe, expect, it } from 'vitest';

import { statementsIn } from './sql-script.js';

describe('statementsIn()', () => {
  it('splits at semicolons outside text, names and comments', () => {
    expect(
      statementsIn(`
        -- a; comment
        insert into t values ('it''s; fine', q'[don't; split]');
        /* another; one */ update "a;b" set x = 1 / 2;

        select 1
      `),
    ).toEqual([
      `-- a; comment
        insert into t values ('it''s; fine', q'[don't; split]')`,
      '/* another; one */ update "a;b" set x = 1 / 2',
      'select 1',
    ]);
  });

  it('keeps a PL/SQL block whole, up to a slash on its own line', () => {
    const block = 'begin\n  a := 4 / 2;\n  b;\nend;';
    const stored = 'create or replace procedure p is\nbegin\n  null;\nend;';

    expect(
      statementsIn(`${block}\n/\n${stored}\n/\ncreate table t (x number);\n`),
    ).toEqual([block, stored, 'create table t (x number)']);
  });

  it('ignores what is empty', () => {
    expect(statementsIn(' ;; -- nothing\n ; ')).toEqual([]);
  });
});
