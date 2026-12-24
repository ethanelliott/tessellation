import { randomUUID } from 'node:crypto';

const REQUEST_ID = /^[\w.:-]{1,128}$/;

export function requestId(incoming: string | undefined): string {
  return incoming !== undefined && REQUEST_ID.test(incoming)
    ? incoming
    : randomUUID();
}
