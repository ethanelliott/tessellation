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

export function valueAt(tree: unknown, path: ConfigPath): unknown {
  let node = tree;
  for (const segment of path) {
    if (Array.isArray(node) || isPlainObject(node)) {
      node = Reflect.get(node, segment);
    } else {
      return undefined;
    }
  }
  return node;
}

export function setAt(tree: unknown, path: ConfigPath, value: unknown): void {
  const holder = valueAt(tree, path.slice(0, -1));
  const key = path.at(-1);
  if (key !== undefined && (Array.isArray(holder) || isPlainObject(holder))) {
    Reflect.set(holder, key, value);
  }
}

export function removeAt(tree: unknown, path: ConfigPath): void {
  const holder = valueAt(tree, path.slice(0, -1));
  const key = path.at(-1);
  if (key !== undefined && isPlainObject(holder)) {
    Reflect.deleteProperty(holder, key);
  }
}
