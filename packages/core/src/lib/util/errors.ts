import { inspect } from 'node:util';

/** The message of an error, or the thrown value as readable text. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === 'string' ? error : inspect(error);
}

/** Whether `error` is a Node.js system error with this `code`, such as `ENOENT`. */
export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}
