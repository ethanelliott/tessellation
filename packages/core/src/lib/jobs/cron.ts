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
  readonly any: boolean;
}

interface FieldSpec {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  /** Names for the values from `min`, such as `jan` for 1. */
  readonly names?: readonly string[];
}

const MINUTE: FieldSpec = { label: 'minute', min: 0, max: 59 };
const HOUR: FieldSpec = { label: 'hour', min: 0, max: 23 };
const DAY_OF_MONTH: FieldSpec = { label: 'day of month', min: 1, max: 31 };
const MONTH: FieldSpec = { label: 'month', min: 1, max: 12, names: MONTHS };
const DAY_OF_WEEK: FieldSpec = {
  label: 'day of week',
  min: 0,
  max: 7,
  names: DAYS,
};

interface TimeParts {
  readonly month: number;
  readonly date: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
}

/** Reads and advances a date in one time zone. Each advance zeroes the smaller units. */
interface Calendar {
  readonly parts: (time: Date) => TimeParts;
  readonly nextMonth: (time: Date) => void;
  readonly nextDay: (time: Date) => void;
  readonly nextHour: (time: Date) => void;
  readonly nextMinute: (time: Date) => void;
}

const UTC_CALENDAR: Calendar = {
  parts: (time) => ({
    month: time.getUTCMonth() + 1,
    date: time.getUTCDate(),
    weekday: time.getUTCDay(),
    hour: time.getUTCHours(),
    minute: time.getUTCMinutes(),
  }),
  nextMonth: (time) => {
    time.setUTCMonth(time.getUTCMonth() + 1, 1);
    time.setUTCHours(0, 0, 0, 0);
  },
  nextDay: (time) => {
    time.setUTCDate(time.getUTCDate() + 1);
    time.setUTCHours(0, 0, 0, 0);
  },
  nextHour: (time) => {
    time.setUTCHours(time.getUTCHours() + 1, 0, 0, 0);
  },
  nextMinute: (time) => {
    time.setUTCMinutes(time.getUTCMinutes() + 1, 0, 0);
  },
};

const LOCAL_CALENDAR: Calendar = {
  parts: (time) => ({
    month: time.getMonth() + 1,
    date: time.getDate(),
    weekday: time.getDay(),
    hour: time.getHours(),
    minute: time.getMinutes(),
  }),
  nextMonth: (time) => {
    time.setMonth(time.getMonth() + 1, 1);
    time.setHours(0, 0, 0, 0);
  },
  nextDay: (time) => {
    time.setDate(time.getDate() + 1);
    time.setHours(0, 0, 0, 0);
  },
  nextHour: (time) => {
    time.setHours(time.getHours() + 1, 0, 0, 0);
  },
  nextMinute: (time) => {
    time.setMinutes(time.getMinutes() + 1, 0, 0);
  },
};

/** A standard five-field cron schedule, with names, steps and `@hourly`-style macros. */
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
    const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
    this.minute = parseField(minute, MINUTE, expression);
    this.hour = parseField(hour, HOUR, expression);
    this.dayOfMonth = parseField(dayOfMonth, DAY_OF_MONTH, expression);
    this.month = parseField(month, MONTH, expression);
    const days = parseField(dayOfWeek, DAY_OF_WEEK, expression);
    this.dayOfWeek = days.values.has(7)
      ? { ...days, values: new Set([...days.values, 0]) }
      : days;
  }

  /** The first matching minute strictly after `after`. */
  next(after: Date): Date {
    const calendar = this.timezone === 'utc' ? UTC_CALENDAR : LOCAL_CALENDAR;
    const time = new Date(after.getTime());
    calendar.nextMinute(time);
    for (let step = 0; step < 100_000; step += 1) {
      const advance = this.advance(calendar.parts(time), calendar);
      if (advance === undefined) {
        return time;
      }
      advance(time);
    }
    throw new Error(`The cron expression "${this.expression}" never matches.`);
  }

  /** How to move towards the next match, or undefined if `parts` matches. */
  private advance(
    parts: TimeParts,
    calendar: Calendar,
  ): ((time: Date) => void) | undefined {
    if (!this.month.values.has(parts.month)) {
      return calendar.nextMonth;
    }
    if (!this.dayMatches(parts.date, parts.weekday)) {
      return calendar.nextDay;
    }
    if (!this.hour.values.has(parts.hour)) {
      return calendar.nextHour;
    }
    if (!this.minute.values.has(parts.minute)) {
      return calendar.nextMinute;
    }
    return undefined;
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

interface Range {
  readonly start: number;
  readonly end: number;
  readonly step: number;
}

function parseField(text: string, spec: FieldSpec, expression: string): Field {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const range = parseRange(part, spec);
    if (range === undefined) {
      throw new Error(
        `Invalid cron expression "${expression}": bad ${spec.label} "${text}".`,
      );
    }
    for (let value = range.start; value <= range.end; value += range.step) {
      values.add(value);
    }
  }
  return { values, any: text.startsWith('*') };
}

/** Parses `*`, `5`, `1-5` or `mon-fri`, each optionally with a `/step`. */
function parseRange(part: string, spec: FieldSpec): Range | undefined {
  const [bounds = ''] = part.split('/');
  const stepText = part.split('/').at(1);
  const step = stepText === undefined ? 1 : Number(stepText);
  if (!Number.isInteger(step) || step < 1) {
    return undefined;
  }
  if (bounds === '*') {
    return { start: spec.min, end: spec.max, step };
  }
  if (bounds.includes('-')) {
    const [from = '', to = ''] = bounds.split('-');
    const start = parseValue(from, spec);
    const end = parseValue(to, spec);
    return start === undefined || end === undefined || start > end
      ? undefined
      : { start, end, step };
  }
  const start = parseValue(bounds, spec);
  if (start === undefined) {
    return undefined;
  }
  return { start, end: stepText === undefined ? start : spec.max, step };
}

function parseValue(token: string, spec: FieldSpec): number | undefined {
  const named = spec.names?.indexOf(token.toLowerCase()) ?? -1;
  let number: number;
  if (named >= 0) {
    number = named + spec.min;
  } else if (/^\d+$/.test(token)) {
    number = Number(token);
  } else {
    return undefined;
  }
  return number >= spec.min && number <= spec.max ? number : undefined;
}
