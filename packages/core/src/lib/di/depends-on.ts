import { isObject } from '../util/objects.js';

const dependencies = new WeakMap<object, readonly object[]>();

/**
 * Says what `target` cannot do without: the tokens that it injects and that
 * only a `provide*()` function registers. `Injector.has()` and the check for
 * missing providers then know that `target` is of no use without them.
 * Returns `target`: a class, a token, a function that injects, or an object
 * whose methods do.
 *
 * ```ts
 * export class Search {
 *   private readonly settings = inject(SearchConfig);
 * }
 *
 * dependsOn(Search, SearchConfig);
 * ```
 */
export function dependsOn<T extends object>(
  target: T,
  ...tokens: readonly object[]
): T {
  dependencies.set(target, tokens);
  return target;
}

export function dependenciesOf(target: unknown): readonly object[] {
  return isObject(target) ? (dependencies.get(target) ?? []) : [];
}
