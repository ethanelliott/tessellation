import { hash } from 'node:crypto';

import {
  boolean,
  field,
  type FieldParser,
  list,
  nested,
  string,
} from '../config/settings-schema.js';
import { isPlainObject } from '../util/objects.js';

/** A part of all users, such as `20%`. */
export type FlagShare = `${number}%`;

/** On for some: those listed, and a share of the others. */
export interface FlagAudience {
  /** The ids of users, or of what else the flag is asked for. */
  for?: readonly string[];
  /** The share of the others that it is on for. Defaults to `0%`. */
  share?: FlagShare;
}

/** Who a flag is on for: everyone, nobody, a share of users or an audience. */
export type FlagRule = boolean | FlagShare | FlagAudience;

export interface Audience {
  readonly ids: readonly string[];
  readonly percent: number;
}

const BUCKETS = 2 ** 32;

const parseShare: Parameters<typeof field<number>>[0] = (
  value,
  path,
  issues,
) => {
  const text =
    typeof value === 'string'
      ? /^\s*(?<percent>\d+(?:\.\d+)?)\s*%\s*$/.exec(value)?.groups?.['percent']
      : undefined;
  const percent = Number(text);
  if (percent >= 0 && percent <= 100) {
    return percent;
  }
  issues.push({ message: 'Expected a share from 0% to 100%.', path });
  return undefined;
};

const audience = nested({
  for: list(string()).default([]),
  share: field<number, FlagShare>(parseShare).default('0%'),
});

const isOn = boolean();

export function flagRule(): FieldParser<Audience, FlagRule, false> {
  return field<Audience, FlagRule>((value, path, issues) => {
    if (isPlainObject(value)) {
      const parsed = audience(value, path, issues);
      return parsed && { ids: parsed.for, percent: parsed.share };
    }
    if (typeof value === 'string' && value.trim().endsWith('%')) {
      const percent = parseShare(value, path, issues);
      return percent === undefined ? undefined : { ids: [], percent };
    }
    const on = isOn(value, path, []);
    if (on === undefined) {
      issues.push({
        message:
          'Expected true, false, a share such as 20%, or a mapping with "for" and "share".',
        path,
      });
      return undefined;
    }
    return { ids: [], percent: on ? 100 : 0 };
  });
}

export function includes(
  { ids, percent }: Audience,
  flag: string,
  id: string | undefined,
): boolean {
  if (percent === 100) {
    return true;
  }
  if (id === undefined) {
    return false;
  }
  return ids.includes(id) || position(flag, id) < percent;
}

function position(flag: string, id: string): number {
  const digest = hash('sha256', JSON.stringify([flag, id]), 'buffer');
  return (digest.readUInt32BE(0) / BUCKETS) * 100;
}
