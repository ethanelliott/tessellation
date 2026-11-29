/**
 * A segment trie router. Patterns are made of static segments, `:name`
 * parameters (one segment) and a final `*` or `*name` wildcard (the rest of
 * the path). Matching prefers static segments, then parameters, then
 * wildcards, and backtracks so a more specific route never hides another.
 */

const PARAM_NAME = /^[A-Za-z_]\w*$/;

class Node<T> {
  statics: Map<string, Node<T>> | undefined;
  param: Node<T> | undefined;
  paramName: string | undefined;
  wildcard: Map<string, T> | undefined;
  wildcardName: string | undefined;
  handlers: Map<string, T> | undefined;
}

export type RouteMatch<T> =
  | { kind: 'found'; value: T; params: string[] }
  | { kind: 'method-not-allowed'; allowed: string[] }
  | { kind: 'not-found' };

export interface PatternSegment {
  kind: 'static' | 'param' | 'wildcard';
  value: string;
}

/** Splits a pattern such as `/users/:id/*rest` into segments. */
export function parsePattern(pattern: string): PatternSegment[] {
  if (!pattern.startsWith('/')) {
    throw new Error(`Route path "${pattern}" must start with "/".`);
  }

  const parts = pattern === '/' ? [] : pattern.slice(1).split('/');
  return parts.map((part, index) => {
    if (part.startsWith(':')) {
      const name = part.slice(1);
      if (!PARAM_NAME.test(name)) {
        throw new Error(`Invalid parameter name "${name}" in "${pattern}".`);
      }
      return { kind: 'param', value: name };
    }
    if (part.startsWith('*')) {
      if (index !== parts.length - 1) {
        throw new Error(`A wildcard must be the last segment of "${pattern}".`);
      }
      const name = part.slice(1) || '*';
      if (name !== '*' && !PARAM_NAME.test(name)) {
        throw new Error(`Invalid wildcard name "${name}" in "${pattern}".`);
      }
      return { kind: 'wildcard', value: name };
    }
    if (part === '') {
      throw new Error(`Route path "${pattern}" has an empty segment.`);
    }
    return { kind: 'static', value: part };
  });
}

export class Router<T> {
  private readonly root = new Node<T>();

  /** Registers a route. Returns its parameter names in match order. */
  add(method: string, pattern: string, value: T): string[] {
    const names: string[] = [];
    let node = this.root;

    for (const segment of parsePattern(pattern)) {
      if (segment.kind === 'static') {
        node.statics ??= new Map();
        let next = node.statics.get(segment.value);
        if (next === undefined) {
          next = new Node();
          node.statics.set(segment.value, next);
        }
        node = next;
      } else if (segment.kind === 'param') {
        if (node.param !== undefined && node.paramName !== segment.value) {
          throw new Error(
            `Route "${pattern}" names a parameter ":${segment.value}" where another route uses ":${node.paramName}".`,
          );
        }
        node.param ??= new Node();
        node.paramName = segment.value;
        names.push(segment.value);
        node = node.param;
      } else {
        if (
          node.wildcard !== undefined &&
          node.wildcardName !== segment.value
        ) {
          throw new Error(
            `Route "${pattern}" names a wildcard "*${segment.value}" where another route uses "*${node.wildcardName}".`,
          );
        }
        node.wildcard ??= new Map();
        node.wildcardName = segment.value;
        names.push(segment.value);
        if (node.wildcard.has(method)) {
          throw new Error(`Duplicate route ${method} ${pattern}.`);
        }
        node.wildcard.set(method, value);
        return names;
      }
    }

    node.handlers ??= new Map();
    if (node.handlers.has(method)) {
      throw new Error(`Duplicate route ${method} ${pattern}.`);
    }
    node.handlers.set(method, value);
    return names;
  }

  /**
   * Finds the route for a method and path. HEAD falls back to GET. A trailing
   * slash is ignored. Parameter values are returned undecoded.
   */
  find(method: string, path: string): RouteMatch<T> {
    if (path.length > 1 && path.endsWith('/')) {
      path = path.slice(0, -1);
    }

    const params: string[] = [];
    const allowed = new Set<string>();
    const value = this.walk(this.root, path, 1, method, params, allowed);

    if (value !== undefined) {
      return { kind: 'found', value, params };
    }
    if (allowed.size > 0) {
      if (allowed.has('GET')) {
        allowed.add('HEAD');
      }
      return { kind: 'method-not-allowed', allowed: [...allowed].sort() };
    }
    return { kind: 'not-found' };
  }

  private walk(
    node: Node<T>,
    path: string,
    start: number,
    method: string,
    params: string[],
    allowed: Set<string>,
  ): T | undefined {
    if (start >= path.length) {
      const found = this.pick(node.handlers, method, allowed);
      if (found !== undefined) {
        return found;
      }
      // "/docs/*" also matches "/docs" with an empty wildcard.
      if (node.wildcard !== undefined) {
        const wildcard = this.pick(node.wildcard, method, allowed);
        if (wildcard !== undefined) {
          params.push('');
          return wildcard;
        }
      }
      return undefined;
    }

    const slash = path.indexOf('/', start);
    const end = slash === -1 ? path.length : slash;
    const next = end + 1;

    if (node.statics !== undefined) {
      const child = node.statics.get(path.slice(start, end));
      if (child !== undefined) {
        const found = this.walk(child, path, next, method, params, allowed);
        if (found !== undefined) {
          return found;
        }
      }
    }

    if (node.param !== undefined && end > start) {
      params.push(path.slice(start, end));
      const found = this.walk(node.param, path, next, method, params, allowed);
      if (found !== undefined) {
        return found;
      }
      params.pop();
    }

    if (node.wildcard !== undefined) {
      const found = this.pick(node.wildcard, method, allowed);
      if (found !== undefined) {
        params.push(path.slice(start));
        return found;
      }
    }

    return undefined;
  }

  private pick(
    handlers: Map<string, T> | undefined,
    method: string,
    allowed: Set<string>,
  ): T | undefined {
    if (handlers === undefined) {
      return undefined;
    }
    const found =
      handlers.get(method) ??
      (method === 'HEAD' ? handlers.get('GET') : undefined);
    if (found === undefined) {
      for (const key of handlers.keys()) {
        allowed.add(key);
      }
    }
    return found;
  }
}
