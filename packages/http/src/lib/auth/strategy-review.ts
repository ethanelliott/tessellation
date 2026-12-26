import type { DoctorFinding } from '@tessellation/core';

import type { AuthStrategy } from './strategy.js';

type Review = () => readonly DoctorFinding[];

const REVIEWS = new WeakMap<AuthStrategy, Review>();

export function withReview(
  strategy: AuthStrategy,
  review: Review,
): AuthStrategy {
  REVIEWS.set(strategy, review);
  return strategy;
}

export function reviewOf(strategy: AuthStrategy): readonly DoctorFinding[] {
  return REVIEWS.get(strategy)?.() ?? [];
}
