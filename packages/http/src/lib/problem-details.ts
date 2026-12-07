import { inspect } from 'node:util';

import { HttpError, statusText } from './errors.js';
import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

/** One link in a problem's `causes`. */
export interface ProblemCause {
  /** For `HttpError` causes. */
  status?: number;
  code?: string;
  /** The error's class name, for internal errors (with `exposeInternal`). */
  name?: string;
  detail: string;
}

/** The body of every error response. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  /** The request path. */
  instance?: string;
  requestId?: string;
  traceId?: string;
  /** Validation problems, for 400 responses to invalid requests. */
  issues?: { in: string; path: string; message: string }[];
  /** The error's causes, outermost first. */
  causes?: ProblemCause[];
  [member: string]: unknown;
}

interface ErrorReplyOptions {
  /** List causes that are not `HttpError`s (their class name and message). */
  exposeInternal?: boolean;
}

const MAX_CAUSES = 10;
const STANDARD_MEMBERS = new Set([
  'type',
  'title',
  'status',
  'code',
  'detail',
  'instance',
  'requestId',
  'traceId',
  'causes',
]);

class ProblemReply extends Reply<ProblemDetails> {
  constructor(
    override readonly error: HttpError,
    body: ProblemDetails,
  ) {
    super(error.status, body, { 'content-type': 'application/problem+json' });
  }
}

export function errorReply(
  error: HttpError,
  options: ErrorReplyOptions = {},
): Reply<ProblemDetails> {
  const body: ProblemDetails = {
    type: error.type,
    title: statusText(error.status),
    status: error.status,
    code: error.code,
    detail: error.message,
  };
  for (const [key, value] of Object.entries(error.details ?? {})) {
    if (!STANDARD_MEMBERS.has(key) && value !== undefined) {
      body[key] = value;
    }
  }
  const causes = causeChain(error, options.exposeInternal ?? false);
  if (causes.length > 0) {
    body.causes = causes;
  }

  const reply = new ProblemReply(error, body);
  for (const [name, value] of Object.entries(error.headers ?? {})) {
    reply.header(name, value);
  }
  return reply;
}

export function identifyProblem(
  reply: Reply,
  request: HttpRequest,
  traceId: string | undefined,
): void {
  if (!(reply instanceof ProblemReply)) {
    return;
  }
  const { body } = reply;
  body.instance ??= request.path;
  if (request.id !== undefined) {
    body.requestId ??= request.id;
  }
  if (traceId !== undefined) {
    body.traceId ??= traceId;
  }
  if (body.causes !== undefined) {
    const { causes } = body;
    delete body.causes;
    body.causes = causes;
  }
}

function causeChain(error: HttpError, exposeInternal: boolean): ProblemCause[] {
  const causes: ProblemCause[] = [];
  const seen = new Set<unknown>([error]);
  let current: unknown = error.cause;
  while (current !== undefined && !seen.has(current)) {
    if (causes.length === MAX_CAUSES) {
      causes.push({ detail: 'More causes were left out.' });
      break;
    }
    seen.add(current);
    const cause = describeCause(current, exposeInternal);
    if (cause === undefined) {
      break;
    }
    causes.push(cause);
    current = current instanceof Error ? current.cause : undefined;
  }
  return causes;
}

function describeCause(
  cause: unknown,
  exposeInternal: boolean,
): ProblemCause | undefined {
  if (cause instanceof HttpError) {
    return { status: cause.status, code: cause.code, detail: cause.message };
  }
  if (!exposeInternal) {
    return undefined;
  }
  if (cause instanceof Error) {
    return { name: cause.name, detail: cause.message };
  }
  return {
    name: typeof cause,
    detail: typeof cause === 'string' ? cause : inspect(cause),
  };
}
