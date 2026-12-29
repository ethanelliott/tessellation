import { z } from 'zod';

import type { ColumnConfig } from '../columns.js';

const LARGEST = 2 ** 31 - 1;
const LARGEST_SMALL = 2 ** 15 - 1;

const largest = ({ small }: ColumnConfig): number =>
  small === true ? LARGEST_SMALL : LARGEST;

const opaque = ({ mapping, encryptedFor }: ColumnConfig): boolean =>
  mapping !== undefined || encryptedFor !== undefined;

function output(config: ColumnConfig): z.ZodType {
  if (opaque(config)) {
    return z.unknown();
  }
  switch (config.kind) {
    case 'id':
    case 'integer':
      return z.int();
    case 'bigint':
      return z.bigint();
    case 'real':
      return z.number();
    case 'boolean':
      return z.boolean();
    case 'timestamp':
      return z.date();
    case 'json':
      return z.unknown();
    case 'bytes':
      return z.instanceof(Uint8Array);
    case 'array':
      return z.array(output(elementOf(config)));
    case 'vector':
      return z.array(z.number());
    default:
      return textual(config);
  }
}

function input(config: ColumnConfig): z.ZodType | undefined {
  if (opaque(config)) {
    return undefined;
  }
  switch (config.kind) {
    case 'id':
    case 'integer':
      return config.small === true
        ? z
            .int()
            .min(-LARGEST_SMALL - 1)
            .max(LARGEST_SMALL)
        : z.int32();
    case 'bigint':
      return bigintText();
    case 'timestamp':
      return timestampText();
    case 'json':
    case 'bytes':
      return undefined;
    case 'array': {
      const element = input(elementOf(config));
      return element === undefined ? undefined : z.array(element);
    }
    case 'vector':
      return z.array(z.number()).length(config.vector?.dimensions ?? 0);
    default:
      return output(config);
  }
}

function text(config: ColumnConfig): z.ZodType | undefined {
  if (opaque(config)) {
    return undefined;
  }
  switch (config.kind) {
    case 'id':
      return z.coerce.number().int().min(1).max(LARGEST);
    case 'integer':
      return z.coerce
        .number()
        .int()
        .min(-largest(config) - 1)
        .max(largest(config));
    case 'real':
      return z.coerce.number();
    case 'boolean':
      return z.stringbool();
    case 'array':
    case 'vector':
      return undefined;
    default:
      return input(config);
  }
}

function textual({ kind, values, decimal }: ColumnConfig): z.ZodType {
  if (values !== undefined) {
    return z.enum(values);
  }
  if (kind === 'uuid') {
    return z.uuid();
  }
  if (kind === 'date') {
    return z.iso.date();
  }
  return decimal === undefined
    ? z.string()
    : z.string().regex(decimalPattern(decimal.scale), {
        error: `Expected a number such as ${(1.5).toFixed(decimal.scale)}, as text`,
      });
}

function decimalPattern(scale: number): RegExp {
  return scale === 0
    ? /^-?\d+$/
    : new RegExp(String.raw`^-?\d+(?:\.\d{1,${scale}})?$`);
}

function bigintText(): z.ZodType {
  return z
    .string()
    .regex(/^-?\d+$/, { error: 'Expected a whole number, as text' })
    .transform(BigInt);
}

function timestampText(): z.ZodType {
  return z.iso.datetime({ offset: true }).transform((at) => new Date(at));
}

function elementOf({ element }: ColumnConfig): ColumnConfig {
  if (element === undefined) {
    throw new TypeError('An array column needs the type of its elements.');
  }
  return element;
}

export const columnSchemas = { output, input, text };
