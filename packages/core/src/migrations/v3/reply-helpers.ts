import type ts from 'typescript';

import { codemod } from '../codemod/codemod.js';
import type { Source } from '../codemod/source.js';

const HTTP = '@tessellation/http';
const STATUSES = { ok: 200, accepted: 202 };

function hasOnlyBody(source: Source, call: ts.CallExpression): boolean {
  return (
    call.typeArguments === undefined &&
    call.arguments.length === 1 &&
    !source.compiler.isSpreadElement(call.arguments[0])
  );
}

function replaceHelper(source: Source, name: string, status: number): void {
  for (const specifier of source.imported(HTTP, name)) {
    const calls = source.callsOf(specifier);
    if (
      calls.length === source.references(specifier).length &&
      calls.every((call) => hasOnlyBody(source, call))
    ) {
      source.rename(specifier, 'reply');
      for (const call of calls) {
        source.insertBefore(call.arguments[0], `${status}, `);
      }
    }
  }
}

function writeRedirectStatus(source: Source): void {
  for (const specifier of source.imported(HTTP, 'redirect')) {
    for (const call of source.callsOf(specifier)) {
      if (hasOnlyBody(source, call)) {
        source.insertAfter(call.arguments[0], ', 302');
      }
    }
  }
}

export const replyHelpers = codemod(HTTP, (source) => {
  for (const [name, status] of Object.entries(STATUSES)) {
    replaceHelper(source, name, status);
  }
  writeRedirectStatus(source);
});
