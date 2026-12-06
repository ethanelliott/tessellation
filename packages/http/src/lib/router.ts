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
      const name = part.length > 1 ? part.slice(1) : '*';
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

/** A route being added. */
interface Registration<T> {
  readonly method: string;
  readonly pattern: string;
  readonly value: T;
}

/** The state of one lookup. */
interface Search {
  readonly path: string;
  readonly method: string;
  readonly params: string[];
  /** Methods that match the path, for a 405. */
  readonly allowed: Set<string>;
}

export class Router<T> {
  private readonly root = new Node<T>();

  /** Adds a route. Returns its parameter names, in order. */
  add(method: string, pattern: string, value: T): string[] {
    const route = { method, pattern, value };
    const names: string[] = [];
    let node = this.root;

    for (const segment of parsePattern(pattern)) {
      if (segment.kind === 'static') {
        node = staticChild(node, segment.value);
        continue;
      }
      names.push(segment.value);
      if (segment.kind === 'wildcard') {
        register(wildcardOf(node, segment.value, pattern), route);
        return names;
      }
      node = paramChild(node, segment.value, pattern);
    }

    node.handlers ??= new Map();
    register(node.handlers, route);
    return names;
  }

  find(method: string, requestPath: string): RouteMatch<T> {
    const path =
      requestPath.length > 1 && requestPath.endsWith('/')
        ? requestPath.slice(0, -1)
        : requestPath;

    const search: Search = { path, method, params: [], allowed: new Set() };
    const value = this.walk(this.root, 1, search);

    if (value !== undefined) {
      return { kind: 'found', value, params: search.params };
    }
    const { allowed } = search;
    if (allowed.size > 0) {
      if (allowed.has('GET')) {
        allowed.add('HEAD');
      }
      return { kind: 'method-not-allowed', allowed: [...allowed].sort() };
    }
    return { kind: 'not-found' };
  }

  /** Matches the path from `start`: static segments first, then parameters, then wildcards. */
  private walk(node: Node<T>, start: number, search: Search): T | undefined {
    const { path, params } = search;
    if (start >= path.length) {
      return this.atEnd(node, search);
    }

    const slash = path.indexOf('/', start);
    const end = slash === -1 ? path.length : slash;

    const child = node.statics?.get(path.slice(start, end));
    if (child !== undefined) {
      const found = this.walk(child, end + 1, search);
      if (found !== undefined) {
        return found;
      }
    }

    if (node.param !== undefined && end > start) {
      params.push(path.slice(start, end));
      const found = this.walk(node.param, end + 1, search);
      if (found !== undefined) {
        return found;
      }
      params.pop();
    }

    const found = pick(node.wildcard, search);
    if (found !== undefined) {
      params.push(path.slice(start));
    }
    return found;
  }

  /** The route at the end of the path, or an empty wildcard. */
  private atEnd(node: Node<T>, search: Search): T | undefined {
    const found = pick(node.handlers, search);
    if (found !== undefined) {
      return found;
    }
    const wildcard = pick(node.wildcard, search);
    if (wildcard !== undefined) {
      search.params.push('');
    }
    return wildcard;
  }
}

function staticChild<T>(node: Node<T>, segment: string): Node<T> {
  node.statics ??= new Map();
  let next = node.statics.get(segment);
  if (next === undefined) {
    next = new Node();
    node.statics.set(segment, next);
  }
  return next;
}

function paramChild<T>(node: Node<T>, name: string, pattern: string): Node<T> {
  if (node.param !== undefined && node.paramName !== name) {
    throw new Error(
      `Route "${pattern}" names a parameter ":${name}" where another route uses ":${node.paramName}".`,
    );
  }
  node.param ??= new Node();
  node.paramName = name;
  return node.param;
}

function wildcardOf<T>(
  node: Node<T>,
  name: string,
  pattern: string,
): Map<string, T> {
  if (node.wildcard !== undefined && node.wildcardName !== name) {
    throw new Error(
      `Route "${pattern}" names a wildcard "*${name}" where another route uses "*${node.wildcardName}".`,
    );
  }
  node.wildcard ??= new Map();
  node.wildcardName = name;
  return node.wildcard;
}

function register<T>(
  handlers: Map<string, T>,
  { method, pattern, value }: Registration<T>,
): void {
  if (handlers.has(method)) {
    throw new Error(`Duplicate route ${method} ${pattern}.`);
  }
  handlers.set(method, value);
}

/** The handler for the method (GET serves HEAD). Records the methods there are otherwise. */
function pick<T>(
  handlers: Map<string, T> | undefined,
  { method, allowed }: Search,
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
