import { errorMessage, hasErrorCode } from '../util/errors.js';
import { isPlainObject } from '../util/objects.js';
import { type ConfigPath, pathKey } from './config-error.js';
import type { ConfigTree } from './loader.js';

interface TemplateIssue {
  path: ConfigPath;
  message: string;
  missing: boolean;
}

export interface ResolvedTemplates {
  tree: ConfigTree;
  issues: TemplateIssue[];
  failed: Set<string>;
  sources: Map<string, string[]>;
  blanks: Map<string, ConfigPath>;
}

export interface TemplateContext {
  env: Readonly<Record<string, string | undefined>>;
  readFile: (path: string) => string;
}

const FAILED = Symbol('FAILED');

type Part = string | { expression: string };

export function resolveTemplates(
  tree: ConfigTree,
  context: TemplateContext,
): ResolvedTemplates {
  const resolver = new TemplateResolver(tree, context);
  const resolved = resolver.resolveNode(tree, []);

  return {
    tree: isPlainObject(resolved) ? resolved : {},
    issues: resolver.issues,
    failed: resolver.failed,
    sources: resolver.sources,
    blanks: resolver.blanks,
  };
}

class Missing {
  constructor(readonly message: string) {}
}

class TemplateResolver {
  readonly issues: TemplateIssue[] = [];
  readonly failed = new Set<string>();
  readonly sources = new Map<string, string[]>();
  readonly blanks = new Map<string, ConfigPath>();

  private readonly memo = new Map<string, unknown>();
  private readonly resolving = new Set<string>();

  constructor(
    private readonly root: ConfigTree,
    private readonly context: TemplateContext,
  ) {}

  resolveNode(node: unknown, path: ConfigPath): unknown {
    const key = pathKey(path);
    if (this.memo.has(key)) {
      return this.memo.get(key);
    }

    this.resolving.add(key);
    let result: unknown;

    try {
      if (typeof node === 'string') {
        result = this.resolveString(node, path);
      } else if (Array.isArray(node)) {
        result = node.map((item, index) =>
          this.unwrap(this.resolveNode(item, [...path, index])),
        );
      } else if (isPlainObject(node)) {
        result = Object.fromEntries(
          Object.entries(node).map(([childKey, child]) => [
            childKey,
            this.unwrap(this.resolveNode(child, [...path, childKey])),
          ]),
        );
      } else {
        result = node;
      }
    } finally {
      this.resolving.delete(key);
    }

    if (result === FAILED) {
      this.failed.add(key);
    }
    this.memo.set(key, result);
    return result;
  }

  private unwrap(value: unknown): unknown {
    return value === FAILED ? undefined : value;
  }

  private resolveString(text: string, path: ConfigPath): unknown {
    let parts: Part[];
    try {
      parts = parseTemplate(text);
    } catch (error) {
      return this.fail(path, errorMessage(error));
    }

    if (parts.length === 1 && typeof parts[0] === 'object') {
      return this.evaluateAlone(parts[0].expression, path);
    }

    let result = '';
    for (const part of parts) {
      if (typeof part === 'string') {
        result += part;
        continue;
      }

      const value = this.evaluate(part.expression, path);
      if (value === FAILED) {
        return FAILED;
      }
      if (typeof value === 'object' && value !== null) {
        return this.fail(
          path,
          `\${${part.expression}} is a ${Array.isArray(value) ? 'list' : 'mapping'} and cannot be inserted into text.`,
        );
      }
      result += String(value);
    }

    return result;
  }

  private evaluateAlone(expression: string, path: ConfigPath): unknown {
    const value = this.evaluate(expression, path);
    if (
      value === '' &&
      splitDefault(expression).fallback === '' &&
      typeof path.at(-1) === 'string'
    ) {
      this.blanks.set(pathKey(path), path);
    }
    return value;
  }

  private evaluate(expression: string, path: ConfigPath): unknown {
    const { body, fallback } = splitDefault(expression);

    if (body === '') {
      return this.fail(path, 'Empty placeholder "${}".');
    }

    const value = this.evaluateBody(body, path);
    if (!(value instanceof Missing)) {
      return value;
    }
    if (fallback !== undefined) {
      return this.resolveString(fallback, path);
    }
    return this.fail(path, value.message, true);
  }

  private evaluateBody(body: string, path: ConfigPath): unknown {
    if (body.startsWith('env:')) {
      return this.fromEnv(body.slice('env:'.length), path);
    }
    if (body.startsWith('file:')) {
      return this.fromFile(body.slice('file:'.length), path);
    }
    return this.fromReference(body, path);
  }

  private fromEnv(name: string, path: ConfigPath): unknown {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return this.fail(path, `Invalid environment variable name "${name}".`);
    }
    const value = this.context.env[name];
    if (value === undefined) {
      return new Missing(`Environment variable ${name} is not set.`);
    }
    this.addSource(path, `env ${name}`);
    return value;
  }

  private fromFile(file: string, path: ConfigPath): unknown {
    try {
      const value = this.context.readFile(file).replace(/\r?\n$/, '');
      this.addSource(path, `file ${file}`);
      return value;
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
        return this.fail(
          path,
          `Could not read file ${file}: ${errorMessage(error)}`,
        );
      }
      return new Missing(`File ${file} does not exist.`);
    }
  }

  private fromReference(body: string, path: ConfigPath): unknown {
    const reference = this.lookup(body);
    if (reference === undefined) {
      return new Missing(`Referenced value ${body} is not set.`);
    }
    if (this.resolving.has(pathKey(reference.path))) {
      return this.fail(path, `Circular reference to ${body}.`);
    }
    const value = this.resolveNode(reference.node, reference.path);
    if (value === FAILED) {
      return this.fail(
        path,
        `Depends on ${body}, which could not be resolved.`,
      );
    }
    return value;
  }

  private lookup(
    reference: string,
  ): { node: unknown; path: ConfigPath } | undefined {
    const path: (string | number)[] = [];
    let node: unknown = this.root;

    for (const segment of reference.split('.')) {
      if (Array.isArray(node) && /^\d+$/.test(segment)) {
        path.push(Number(segment));
        node = node[Number(segment)];
      } else if (isPlainObject(node) && Object.hasOwn(node, segment)) {
        path.push(segment);
        node = node[segment];
      } else {
        return undefined;
      }

      if (node === undefined) {
        return undefined;
      }
    }

    return { node, path };
  }

  private addSource(path: ConfigPath, source: string): void {
    const key = pathKey(path);
    const existing = this.sources.get(key) ?? [];
    if (!existing.includes(source)) {
      existing.push(source);
    }
    this.sources.set(key, existing);
  }

  private fail(
    path: ConfigPath,
    message: string,
    missing = false,
  ): typeof FAILED {
    this.issues.push({ path, message, missing });
    return FAILED;
  }
}

function parseTemplate(text: string): Part[] {
  const parts: Part[] = [];
  let literal = '';
  let index = 0;

  while (index < text.length) {
    if (text.startsWith('$${', index)) {
      literal += '${';
      index += 3;
      continue;
    }

    if (text.startsWith('${', index)) {
      const end = findClosingBrace(text, index + 2);
      if (end === -1) {
        throw new Error(`Unclosed placeholder in "${text}".`);
      }
      if (literal !== '') {
        parts.push(literal);
        literal = '';
      }
      parts.push({ expression: text.slice(index + 2, end) });
      index = end + 1;
      continue;
    }

    literal += text[index];
    index += 1;
  }

  if (literal !== '' || parts.length === 0) {
    parts.push(literal);
  }

  return parts;
}

function findClosingBrace(text: string, start: number): number {
  let depth = 1;

  for (let index = start; index < text.length; index += 1) {
    if (text.startsWith('${', index)) {
      depth += 1;
      index += 1;
    } else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }

  return -1;
}

function splitDefault(expression: string): {
  body: string;
  fallback?: string;
} {
  let depth = 0;

  for (let index = 0; index < expression.length; index += 1) {
    if (expression.startsWith('${', index)) {
      depth += 1;
      index += 1;
    } else if (expression[index] === '}') {
      depth -= 1;
    } else if (depth === 0 && expression.startsWith(':-', index)) {
      return {
        body: expression.slice(0, index),
        fallback: expression.slice(index + 2),
      };
    }
  }

  return { body: expression };
}
