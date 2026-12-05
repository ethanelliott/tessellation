const MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

interface Field {
  readonly values: ReadonlySet<number>;
  /** Whether the field starts with `*` (matters for day-of-month/day-of-week). */
  readonly any: boolean;
}

/**
 * A standard five-field cron schedule: minute, hour, day of month, month,
 * day of week. Supports `*`, lists, ranges, steps (`*\/15`, `1-30/2`), month
 * and day names, `7` for Sunday, and `@hourly`-style macros. As in classic
 * cron, when both day fields are restricted a day matches either.
 */
export class CronSchedule {
  private readonly minute: Field;
  private readonly hour: Field;
  private readonly dayOfMonth: Field;
  private readonly month: Field;
  private readonly dayOfWeek: Field;

  constructor(
    readonly expression: string,
    readonly timezone: 'utc' | 'local' = 'utc',
  ) {
    const source = MACROS[expression.trim().toLowerCase()] ?? expression.trim();
    const parts = source.split(/\s+/);
    if (parts.length !== 5) {
      throw new Error(
        `Invalid cron expression "${expression}": expected 5 fields.`,
      );
    }
    const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [
      string,
      string,
      string,
      string,
      string,
    ];
    this.minute = parseField(minute, 0, 59, expression, 'minute');
    this.hour = parseField(hour, 0, 23, expression, 'hour');
    this.dayOfMonth = parseField(dayOfMonth, 1, 31, expression, 'day of month');
    this.month = parseField(month, 1, 12, expression, 'month', MONTHS);
    const days = parseField(dayOfWeek, 0, 7, expression, 'day of week', DAYS);
    // 7 is Sunday too.
    this.dayOfWeek = days.values.has(7)
      ? { ...days, values: new Set([...days.values, 0]) }
      : days;
  }

  /** The first matching minute strictly after `after`. */
  next(after: Date): Date {
    const utc = this.timezone === 'utc';
    const time = new Date(after.getTime());
    if (utc) {
      time.setUTCSeconds(0, 0);
      time.setUTCMinutes(time.getUTCMinutes() + 1);
    } else {
      time.setSeconds(0, 0);
      time.setMinutes(time.getMinutes() + 1);
    }

    // Jump field by field; bounded so impossible dates (Feb 30) end.
    for (let step = 0; step < 100_000; step += 1) {
      const month = (utc ? time.getUTCMonth() : time.getMonth()) + 1;
      const date = utc ? time.getUTCDate() : time.getDate();
      const weekday = utc ? time.getUTCDay() : time.getDay();
      const hour = utc ? time.getUTCHours() : time.getHours();
      const minute = utc ? time.getUTCMinutes() : time.getMinutes();

      if (!this.month.values.has(month)) {
        if (utc) {
          time.setUTCMonth(time.getUTCMonth() + 1, 1);
          time.setUTCHours(0, 0, 0, 0);
        } else {
          time.setMonth(time.getMonth() + 1, 1);
          time.setHours(0, 0, 0, 0);
        }
      } else if (!this.dayMatches(date, weekday)) {
        if (utc) {
          time.setUTCDate(date + 1);
          time.setUTCHours(0, 0, 0, 0);
        } else {
          time.setDate(date + 1);
          time.setHours(0, 0, 0, 0);
        }
      } else if (!this.hour.values.has(hour)) {
        if (utc) {
          time.setUTCHours(hour + 1, 0, 0, 0);
        } else {
          time.setHours(hour + 1, 0, 0, 0);
        }
      } else if (!this.minute.values.has(minute)) {
        if (utc) {
          time.setUTCMinutes(minute + 1, 0, 0);
        } else {
          time.setMinutes(minute + 1, 0, 0);
        }
      } else {
        return time;
      }
    }
    throw new Error(`The cron expression "${this.expression}" never matches.`);
  }

  private dayMatches(date: number, weekday: number): boolean {
    const byDate = this.dayOfMonth.values.has(date);
    const byWeekday = this.dayOfWeek.values.has(weekday);
    if (this.dayOfMonth.any || this.dayOfWeek.any) {
      return byDate && byWeekday;
    }
    return byDate || byWeekday;
  }
}

function parseField(
  text: string,
  min: number,
  max: number,
  expression: string,
  label: string,
  names?: readonly string[],
): Field {
  const values = new Set<number>();
  const fail = (): never => {
    throw new Error(
      `Invalid cron expression "${expression}": bad ${label} "${text}".`,
    );
  };
  const value = (token: string): number => {
    const named = names?.indexOf(token.toLowerCase()) ?? -1;
    const number =
      named >= 0
        ? named + (min === 1 ? 1 : 0)
        : /^\d+$/.test(token)
          ? Number(token)
          : Number.NaN;
    if (!(number >= min && number <= max)) {
      fail();
    }
    return number;
  };

  for (const part of text.split(',')) {
    const [range = '', stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) {
      fail();
    }
    let start: number;
    let end: number;
    if (range === '*') {
      start = min;
      end = max;
    } else if (range.includes('-')) {
      const [from = '', to = ''] = range.split('-');
      start = value(from);
      end = value(to);
      if (start > end) {
        fail();
      }
    } else {
      start = value(range);
      end = stepText === undefined ? start : max;
    }
    for (let current = start; current <= end; current += step) {
      values.add(current);
    }
  }

  // As in Vixie cron, a field starting with `*` (including `*/2`) counts as
  // unrestricted when combining the day-of-month and day-of-week fields.
  return { values, any: text.startsWith('*') };
}
