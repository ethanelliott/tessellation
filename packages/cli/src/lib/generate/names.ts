import { UsageError } from '../usage-error.js';

export interface Names {
  /** `orderItems` */
  readonly list: string;
  /** `orderItem` */
  readonly one: string;
  /** `OrderItem` */
  readonly type: string;
  /** `order_items` */
  readonly table: string;
  /** `order-items` */
  readonly path: string;
  /** `order-item` */
  readonly file: string;
  /** `order items` */
  readonly listLabel: string;
  /** `order item` */
  readonly label: string;
}

const ENDINGS: readonly (readonly [RegExp, string])[] = [
  [/(ss|us|is)$/, '$1'],
  [/([^aeiou])ies$/, '$1y'],
  [/(x|z|ch|sh|ss|us)es$/, '$1'],
  [/s$/, ''],
];

export function namesOf(plural: string, singular?: string): Names {
  const list = words(plural);
  const one = singular === undefined ? singularOf(list) : words(singular);
  return {
    list: camelCase(list),
    one: camelCase(one),
    type: pascalCase(one),
    table: list.join('_'),
    path: list.join('-'),
    file: one.join('-'),
    listLabel: list.join(' '),
    label: one.join(' '),
  };
}

export function camelCase([first = '', ...rest]: readonly string[]): string {
  return first + pascalCase(rest);
}

export function words(name: string): string[] {
  if (!/^[a-z][\w-]*$/i.test(name)) {
    throw new UsageError(
      `"${name}" is not a valid name: use letters, digits, "-" and "_", starting with a letter.`,
    );
  }
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[-_]+/)
    .filter((word) => word !== '');
}

function pascalCase(parts: readonly string[]): string {
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function singularOf(list: readonly string[]): string[] {
  return [...list.slice(0, -1), singularWord(list.at(-1) ?? '')];
}

function singularWord(word: string): string {
  const [ending, replacement] = ENDINGS.find(([known]) => known.test(word)) ?? [
    /$/,
    '',
  ];
  return word.replace(ending, replacement);
}
