import type { HealthServerResponse } from '../health/health-server.js';

export type FromProcess =
  | { readonly kind: 'started' }
  | {
      readonly kind: 'publish';
      readonly topic: string;
      readonly message: string;
    }
  | {
      readonly kind: 'answer';
      readonly id: number;
      readonly response: HealthServerResponse | undefined;
    };

export type ToProcess =
  | { readonly kind: 'stop' }
  | {
      readonly kind: 'publish';
      readonly topic: string;
      readonly message: string;
    }
  | { readonly kind: 'ask'; readonly id: number; readonly path: string };

const ENVELOPE = 'tessellation';

export function wrap(message: FromProcess | ToProcess): object {
  return { [ENVELOPE]: message };
}

export function fromProcess(received: unknown): FromProcess | undefined {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only wrap() makes envelopes, in this package's other process.
  return unwrap(received) as FromProcess | undefined;
}

export function toProcess(received: unknown): ToProcess | undefined {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only wrap() makes envelopes, in this package's other process.
  return unwrap(received) as ToProcess | undefined;
}

function unwrap(received: unknown): unknown {
  return typeof received === 'object' &&
    received !== null &&
    ENVELOPE in received
    ? received[ENVELOPE]
    : undefined;
}
