declare const VALUE: unique symbol;

/** Something a job can wait for, with a value of type `T`. */
export interface JobEvent<T> {
  readonly name: string;
  readonly [VALUE]?: T;
}

/**
 * Defines an event that a job waits for with `waitFor()`, and that
 * `emit()` of its queue sends.
 *
 * ```ts
 * export const Paid = defineJobEvent<{ amount: number }>('paid');
 * await inject(Orders).emit({ key: order.id }, Paid, { amount: 20 });
 * ```
 */
export function defineJobEvent<T = undefined>(name: string): JobEvent<T> {
  return { name };
}
