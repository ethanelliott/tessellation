import { InjectionToken, type Type } from './token.js';

const EMPTY_CLASS = /^class(?:\s+[\w$]+)?(?:\s+extends\s[^{]*)?\s*\{\s*\}$/;

export function looksAbstract(cls: Type<unknown>): boolean {
  const source = Function.prototype.toString
    .call(cls)
    .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  if (!EMPTY_CLASS.test(source)) {
    return false;
  }
  const parent: unknown = Reflect.getPrototypeOf(cls);
  return !isClass(parent) || looksAbstract(parent);
}

export function isClass(value: unknown): value is Type<unknown> {
  return (
    typeof value === 'function' &&
    /^class[\s{]/.test(Function.prototype.toString.call(value))
  );
}

export function hintFor(token: unknown): string | undefined {
  if (token instanceof InjectionToken) {
    return token.hint;
  }
  if (!isClass(token)) {
    return undefined;
  }

  if (looksAbstract(token)) {
    return `${token.name} has no members at runtime, so it looks abstract: list an implementation in providers, such as provide(${token.name}, { useClass: ... }).`;
  }

  if (token.length > 0) {
    return `${token.name} takes constructor arguments, so it cannot be created automatically. Use inject() for its dependencies instead.`;
  }

  return undefined;
}
