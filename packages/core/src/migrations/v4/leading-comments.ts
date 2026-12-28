import type ts from 'typescript';

import type { Source } from '../codemod/source.js';

const BLANK_LINE = /\n[ \t]*\r?\n/;

export function startWithComments(
  source: Source,
  statement: ts.Statement,
): number {
  const text = source.slice(0, statement.getStart());
  const comments =
    source.compiler.getLeadingCommentRanges(text, statement.getFullStart()) ??
    [];
  let start = statement.getStart();
  for (const comment of comments.toReversed()) {
    if (BLANK_LINE.test(source.slice(comment.end, start))) {
      break;
    }
    start = comment.pos;
  }
  return start;
}
