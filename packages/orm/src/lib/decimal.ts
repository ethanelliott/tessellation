import type { ColumnConfig } from './columns.js';

export interface DecimalSize {
  readonly precision: number;
  readonly scale: number;
}

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

/** The size a decimal column was defined with. */
export function decimalSize(column: ColumnConfig): DecimalSize {
  if (column.decimal === undefined) {
    throw new TypeError(`A ${column.kind} column is not a decimal.`);
  }
  return column.decimal;
}

/** A decimal as a whole number of its smallest unit, refusing what the column cannot hold exactly. */
export function decimalUnits(column: ColumnConfig, value: unknown): bigint {
  const { precision, scale } = decimalSize(column);
  const match = typeof value === 'string' ? DECIMAL.exec(value) : null;
  if (match === null) {
    throw new TypeError(
      `A decimal is text such as '12.50', not ${typeof value === 'string' ? `'${value}'` : typeof value}.`,
    );
  }
  const [, sign, whole, given = ''] = match;
  const fraction = withoutEndingZeros(given);
  if (fraction.length > scale) {
    throw new RangeError(
      `${match[0]} has more than ${scale} decimal places; round it first.`,
    );
  }
  const digits = `${whole}${fraction.padEnd(scale, '0')}`.replace(/^0+/, '');
  if (digits.length > precision) {
    throw new RangeError(
      `${match[0]} does not fit a decimal of ${precision} digits, ${scale} of them after the point.`,
    );
  }
  return BigInt(`${sign}${digits === '' ? '0' : digits}`);
}

function withoutEndingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === '0') {
    end -= 1;
  }
  return digits.slice(0, end);
}

/** The decimal that `units` of a column's smallest unit make. */
export function decimalText(column: ColumnConfig, units: bigint): string {
  const { scale } = decimalSize(column);
  const digits = String(units < 0n ? -units : units).padStart(scale + 1, '0');
  const split = digits.length - scale;
  const fraction = scale === 0 ? '' : `.${digits.slice(split)}`;
  return `${units < 0n ? '-' : ''}${digits.slice(0, split)}${fraction}`;
}
