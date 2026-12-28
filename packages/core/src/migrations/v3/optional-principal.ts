import { codemod } from '../codemod/codemod.js';

const HTTP = '@tessellation/http';

export const optionalPrincipal = codemod(HTTP, (source) => {
  for (const specifier of source.imported(HTTP, 'principal')) {
    for (const call of source.callsOf(specifier)) {
      if (call.arguments.length === 0) {
        source.addOnlyArgument(call, '{ optional: true }');
      }
    }
  }
  for (const specifier of source.imported(HTTP, 'requirePrincipal')) {
    source.rename(specifier, 'principal');
  }
});
