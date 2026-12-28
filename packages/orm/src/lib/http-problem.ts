export const HTTP_PROBLEM: unique symbol = Symbol.for(
  'tessellation.http-problem',
);

export interface HttpProblem {
  readonly status: number;
  readonly code?: string;
  readonly detail?: string;
}
