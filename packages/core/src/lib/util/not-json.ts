const HINTS = new Map([
  [
    'Response',
    'Return its body with reply(), which takes a status and headers, or pass on the answer of another service with forward()',
  ],
  ['ReadableStream', 'Return it with stream()'],
  ['Promise', 'Await it first'],
  ['Map', 'Make it an object with Object.fromEntries()'],
  ['Set', 'Make it a list with [...set]'],
]);

const BYTES =
  'Make it text with toString("base64"), or store it and pass on its key';

function isPlain(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasToJson(value: object): boolean {
  return 'toJSON' in value && typeof value.toJSON === 'function';
}

export function isNotJson(value: unknown): value is object {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isPlain(value) &&
    (ArrayBuffer.isView(value) ||
      (!hasToJson(value) && Object.keys(value).length === 0))
  );
}

export function explainNotJson(value: object): string {
  const constructor: unknown = Reflect.get(value, 'constructor');
  const kind = typeof constructor === 'function' ? constructor.name : 'Object';
  const hint = ArrayBuffer.isView(value) ? BYTES : HINTS.get(kind);
  return `an instance of ${kind}, which JSON has no form for${hint === undefined ? '' : `. ${hint}`}`;
}

export function findNotJson(
  value: unknown,
  path: string,
  seen: ReadonlySet<unknown> = new Set(),
): string | undefined {
  if (typeof value === 'bigint') {
    return `${path} is a bigint, which JSON has no form for. Make it text`;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return undefined;
  }
  if (isNotJson(value)) {
    return `${path} is ${explainNotJson(value)}`;
  }
  if (hasToJson(value)) {
    return undefined;
  }
  const inside = new Set([...seen, value]);
  for (const [key, item] of Object.entries(value)) {
    const at = Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`;
    const found = findNotJson(item, at, inside);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

export function checkJobData(data: unknown): void {
  const lost = findNotJson(data, 'data');
  if (lost !== undefined) {
    throw new TypeError(`A job is kept as JSON, but its ${lost}.`);
  }
}
