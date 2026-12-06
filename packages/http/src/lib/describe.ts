/** How a value reads in an error message: `null`, `a string`, `an instance of Map`. */
export function describeValue(value: unknown): string {
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === 'object') {
    const constructor: unknown = Reflect.get(value, 'constructor');
    return `an instance of ${typeof constructor === 'function' ? constructor.name : 'Object'}`;
  }
  return `a ${typeof value}`;
}
