import { isPlainObject } from '../util/objects.js';
import type { ConfigPath } from './config-error.js';

export function writtenValue(
  tree: unknown,
  path: ConfigPath,
): { readonly value: unknown; readonly path: ConfigPath } {
  let value = tree;
  for (const [index, segment] of path.entries()) {
    if (!Array.isArray(value) && !isPlainObject(value)) {
      return { value, path: path.slice(0, index) };
    }
    value = Reflect.get(value, segment);
  }
  return { value, path };
}
