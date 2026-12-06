import type { StandardSchemaIssue, StandardSchemaV1 } from '@tessellation/core';

import type { CompiledRoute, ParamLevel } from './compile.js';
import { badRequest } from './errors.js';
import type { RawQuery } from './routes.js';

type Schema = StandardSchemaV1;

export interface ValidationIssue {
  in: 'params' | 'query' | 'body';
  path: string;
  message: string;
}

/** Where validation issues are collected, for one part of the request. */
export interface IssueSink {
  readonly location: ValidationIssue['in'];
  readonly issues: ValidationIssue[];
}

/** The result of a schema that validates asynchronously. */
export class Pending {
  constructor(readonly result: Promise<unknown>) {}
}

/** The validated value, `Pending` for an async schema, or undefined with issues added. */
export function validate(
  schema: Schema,
  value: unknown,
  sink: IssueSink,
): unknown {
  const result = schema['~standard'].validate(value);
  return result instanceof Promise
    ? new Pending(result.then((settled) => outcome(settled, sink)))
    : outcome(result, sink);
}

/** Decodes and validates a route's path parameters, level by level. */
export function validateParams(
  route: CompiledRoute,
  values: readonly string[],
  issues: ValidationIssue[],
): Record<string, unknown> | Promise<Record<string, unknown>> {
  const params = decodeParams(route.paramNames, values);
  const levels = route.paramLevels;
  for (let index = 0; index < levels.length; index += 1) {
    const output = validateLevel(levels[index], params, issues);
    if (output instanceof Pending) {
      return validateLater(output, {
        levels: levels.slice(index + 1),
        params,
        issues,
      });
    }
    assignOutput(params, output);
  }
  return params;
}

interface RemainingLevels {
  readonly levels: readonly ParamLevel[];
  readonly params: Record<string, unknown>;
  readonly issues: ValidationIssue[];
}

async function validateLater(
  pending: Pending,
  { levels, params, issues }: RemainingLevels,
): Promise<Record<string, unknown>> {
  assignOutput(params, await pending.result);
  for (const level of levels) {
    let output = validateLevel(level, params, issues);
    if (output instanceof Pending) {
      output = await output.result;
    }
    assignOutput(params, output);
  }
  return params;
}

function assignOutput(params: Record<string, unknown>, output: unknown): void {
  if (output !== undefined) {
    Object.assign(params, output);
  }
}

function validateLevel(
  level: ParamLevel,
  params: Record<string, unknown>,
  issues: ValidationIssue[],
): unknown {
  const input: Record<string, unknown> = {};
  for (const name of level.names) {
    input[name] = params[name];
  }
  return validate(level.schema, input, { location: 'params', issues });
}

function outcome(
  result: Awaited<ReturnType<Schema['~standard']['validate']>>,
  sink: IssueSink,
): unknown {
  if (result.issues === undefined) {
    return result.value;
  }
  for (const issue of result.issues) {
    sink.issues.push({
      in: sink.location,
      path: issuePath(issue),
      message: issue.message,
    });
  }
  return undefined;
}

function issuePath(issue: StandardSchemaIssue): string {
  return (issue.path ?? [])
    .map((segment) =>
      String(typeof segment === 'object' ? segment.key : segment),
    )
    .join('.');
}

/** The detail of a 400 for invalid input: the first issue, and how many more. */
export function invalidRequestDetail(
  issues: readonly ValidationIssue[],
): string {
  const first = issues.at(0);
  if (first === undefined) {
    return 'The request is not valid.';
  }
  const where = first.path === '' ? first.in : `${first.in}.${first.path}`;
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : '';
  const message = first.message.replace(/\.$/, '');
  return `The request is invalid: ${where}: ${message}${more}.`;
}

function decodeParams(
  names: readonly string[],
  values: readonly string[],
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (let index = 0; index < names.length; index += 1) {
    params[names[index]] = decodeComponent(values[index]);
  }
  return params;
}

function decodeComponent(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch (error) {
    throw badRequest('The request path is not correctly URL-encoded.', {
      cause: error,
      code: 'invalid_path_encoding',
    });
  }
}

export function parseQuery(query: string): RawQuery {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an empty object fits any record; no prototype keeps keys such as __proto__ plain data.
  const result = Object.create(null) as RawQuery;
  if (query === '') {
    return result;
  }

  for (const pair of query.split('&')) {
    if (pair === '') {
      continue;
    }
    const equals = pair.indexOf('=');
    const key = decodeQueryComponent(
      equals === -1 ? pair : pair.slice(0, equals),
    );
    const value =
      equals === -1 ? '' : decodeQueryComponent(pair.slice(equals + 1));
    const existing = result[key] as RawQuery[string] | undefined;
    if (existing === undefined) {
      result[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  }

  return result;
}

function decodeQueryComponent(value: string): string {
  const spaced = value.includes('+') ? value.replaceAll('+', ' ') : value;
  if (!spaced.includes('%')) {
    return spaced;
  }
  try {
    return decodeURIComponent(spaced);
  } catch (error) {
    throw badRequest('The query string is not correctly URL-encoded.', {
      cause: error,
    });
  }
}
