import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/** Something that `doctor` found. */
export interface DoctorFinding {
  /** A `problem` makes `doctor` fail. `advice` is worth a look, and may be fine. */
  readonly level: 'advice' | 'problem';
  /** What is wrong, in a sentence. */
  readonly message: string;
  /** What to do about it. */
  readonly fix?: string;
}

/** A check that `doctor` makes, for `provideDoctorCheck()`. */
export interface DoctorCheck {
  /** What is checked, such as `payments`. */
  name: string;
  /**
   * Set true for a check that connects to something, such as a database. It
   * runs only with `--connect`. Don't change anything there.
   */
  connects?: boolean;
  /**
   * Returns what it finds, and nothing when all is well. Runs in the
   * injection context, in an application that is not started. A `ConfigError`
   * is not a finding of its own: `doctor` reports the configuration already.
   */
  run: () => readonly DoctorFinding[] | Promise<readonly DoctorFinding[]>;
}

export const DOCTOR_CHECKS = new InjectionToken<DoctorCheck[]>('DOCTOR_CHECKS');

/**
 * Adds a check to `tessellation doctor`, which looks for mistakes before an
 * application goes to production.
 *
 * @example
 * ```ts
 * provideDoctorCheck({
 *   name: 'payments',
 *   run: () =>
 *     inject(PaymentsConfig).sandbox
 *       ? [{ level: 'problem', message: 'Payments go to the sandbox.' }]
 *       : [],
 * });
 * ```
 */
export function provideDoctorCheck(check: DoctorCheck): Provider {
  return provide(DOCTOR_CHECKS, { useValue: check, multi: true });
}
