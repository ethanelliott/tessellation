import pg from 'pg';

type Parse = (text: string) => unknown;

const { TIMESTAMP, TIMESTAMPTZ } = pg.types.builtins;

const texts = new WeakMap<Date, string>();

export const valueTypes: pg.CustomTypesConfig = {
  getTypeParser: (oid, format) => {
    const parse: unknown = pg.types.getTypeParser(oid, format);
    return oid === TIMESTAMP && isParser(parse) ? remembering(parse) : parse;
  },
};

function isParser(value: unknown): value is Parse {
  return typeof value === 'function';
}

function remembering(parse: Parse): Parse {
  return (text) => {
    const value = parse(text);
    if (value instanceof Date) {
      texts.set(value, text);
    }
    return value;
  };
}

export function zonelessTime(value: unknown): unknown {
  const text = value instanceof Date ? texts.get(value) : value;
  return typeof text === 'string' ? inUtc(text) : value;
}

function inUtc(text: string): unknown {
  const parse: unknown = pg.types.getTypeParser(TIMESTAMPTZ);
  return isParser(parse) ? parse(text.replace(/(?: BC)?$/, '+00$&')) : text;
}
