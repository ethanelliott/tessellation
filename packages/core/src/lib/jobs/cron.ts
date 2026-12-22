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

interface Calendar {
  readonly parts: (time: Date) => TimeParts;
  readonly nextMonth: (time: Date) => void;
  readonly nextDay: (time: Date) => void;
  readonly nextHour: (time: Date) => void;
  readonly nextMinute: (time: Date) => void;
  readonly clockChange: (time: Date) => ClockChange;
}

interface ClockChange {
  readonly skippedHours: readonly number[];
  readonly repeated: boolean;
}

const NO_CLOCK_CHANGE: ClockChange = { skippedHours: [], repeated: false };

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
  clockChange: () => NO_CLOCK_CHANGE,
};

const DAY_MINUTES = 24 * 60;

function minuteOfDay({ hour, minute }: TimeParts): number {
  return hour * 60 + minute;
}

function zonedCalendar(timeZone: string): Calendar {
  const format = timeZoneFormat(timeZone);
  const parts = (time: Date): TimeParts => {
    const fields = new Map(
      format.formatToParts(time).map((part) => [part.type, part.value]),
    );
    return {
      month: Number(fields.get('month')),
      date: Number(fields.get('day')),
      weekday: DAYS.indexOf((fields.get('weekday') ?? '').toLowerCase()),
      hour: Number(fields.get('hour')),
      minute: Number(fields.get('minute')),
    };
  };
  const nextMinute = (time: Date): void => {
    time.setUTCSeconds(0, 0);
    time.setTime(time.getTime() + 60_000);
  };
  const skipMinutes = (time: Date, minutes: number): void => {
    time.setUTCSeconds(0, 0);
    time.setTime(time.getTime() + minutes * 60_000);
  };
  const nextDay = (time: Date): void => {
    const from = parts(time);
    skipMinutes(time, DAY_MINUTES - minuteOfDay(from));
    const landed = parts(time);
    if (landed.date !== from.date) {
      const late = minuteOfDay(landed);
      skipMinutes(time, -late);
      if (parts(time).date === from.date) {
        skipMinutes(time, late);
      }
    }
  };
  return {
    parts,
    nextMonth: nextDay,
    nextDay,
    nextHour: (time) => {
      skipMinutes(time, 60 - parts(time).minute);
    },
    nextMinute,
    clockChange: (time) => clockChangeAt(time, parts),
  };
}

function clockChangeAt(time: Date, parts: Calendar['parts']): ClockChange {
  const now = parts(time);
  const hourAgo = parts(new Date(time.getTime() - 3_600_000));
  const minuteAgo = parts(new Date(time.getTime() - 60_000));
  const before = minuteAgo.date === now.date ? minuteAgo.hour : -1;
  return {
    skippedHours: hoursBetween(before, now.hour),
    repeated: hourAgo.date === now.date && hourAgo.hour === now.hour,
  };
}

function hoursBetween(before: number, after: number): number[] {
  return Array.from(
    { length: Math.max(0, after - before - 1) },
    (_, index) => before + 1 + index,
  );
}

function timeZoneFormat(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
  } catch (error) {
    throw new Error(
      `Invalid time zone "${timeZone}": use an IANA name such as "Europe/Paris".`,
      { cause: error },
    );
  }
}

export class CronSchedule {
  private readonly minute: Field;
  private readonly hour: Field;
  private readonly dayOfMonth: Field;
  private readonly month: Field;
  private readonly dayOfWeek: Field;
  private readonly calendar: Calendar;

  constructor(
    readonly expression: string,
    readonly timezone = 'UTC',
  ) {
    this.calendar = timezone === 'UTC' ? UTC_CALENDAR : zonedCalendar(timezone);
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

  next(after: Date): Date {
    const { calendar } = this;
    const time = new Date(after.getTime());
    calendar.nextMinute(time);
    for (let step = 0; step < 100_000; step += 1) {
      const advance = this.advance(time, calendar);
      if (advance === undefined) {
        return time;
      }
      advance(time);
    }
    throw new Error(`The cron expression "${this.expression}" never matches.`);
  }

  private advance(
    time: Date,
    calendar: Calendar,
  ): ((time: Date) => void) | undefined {
    const parts = calendar.parts(time);
    if (!this.month.values.has(parts.month)) {
      return calendar.nextMonth;
    }
    if (!this.dayMatches(parts.date, parts.weekday)) {
      return calendar.nextDay;
    }
    const change = this.hour.any ? NO_CLOCK_CHANGE : calendar.clockChange(time);
    if (change.skippedHours.some((hour) => this.hour.values.has(hour))) {
      return undefined;
    }
    if (change.repeated || !this.hour.values.has(parts.hour)) {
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

function parseRange(part: string, spec: FieldSpec): Range | undefined {
  const [bounds = '', stepText, ...extra] = part.split('/') as (
    string | undefined
  )[];
  const step = stepText === undefined ? 1 : Number(stepText);
  if (extra.length > 0 || !Number.isInteger(step) || step < 1) {
    return undefined;
  }
  if (bounds === '*') {
    return { start: spec.min, end: spec.max, step };
  }
  if (bounds.includes('-')) {
    const [from, ...to] = bounds.split('-');
    const start = parseValue(from, spec);
    const end = parseValue(to.join('-'), spec);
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
