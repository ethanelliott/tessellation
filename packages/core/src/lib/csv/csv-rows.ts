import { CsvError } from './csv-error.js';
import { RowEnd } from './row-end.js';

export interface CsvRow {
  readonly line: number;
  readonly cells: readonly string[];
}

interface CsvLimits {
  readonly separator: string;
  readonly maxRowSize: number;
}

interface Cell {
  readonly text: string;
  readonly end: number;
}

const QUOTE = '"';

export class CsvRows {
  private rest = '';
  private waiting: string[] = [];
  private size = 0;
  private line = 1;
  private readonly rowEnd: RowEnd;

  constructor(private readonly limits: CsvLimits) {
    this.rowEnd = new RowEnd(limits.separator);
  }

  *add(text: string): Generator<CsvRow> {
    this.waiting.push(text);
    this.size += text.length;
    if (this.rowEnd.isIn(text)) {
      yield* this.take(false);
      this.rowEnd.restart();
      this.rowEnd.isIn(this.rest);
    }
    if (this.size > this.limits.maxRowSize) {
      throw new CsvError(
        this.line,
        `The row is longer than ${this.limits.maxRowSize} characters; a quote may not be closed.`,
      );
    }
  }

  *end(): Generator<CsvRow> {
    yield* this.take(true);
    if (this.rest !== '') {
      throw new CsvError(this.line, 'A quote is not closed.');
    }
  }

  private *take(last: boolean): Generator<CsvRow> {
    this.rest += this.waiting.join('');
    this.waiting = [];
    let start = 0;
    while (start < this.rest.length) {
      const row = this.rowAt(start, last);
      if (row === undefined) {
        break;
      }
      const { cells, end } = row;
      const { line } = this;
      this.line += newlinesIn(this.rest, start, end);
      start = end;
      if (cells.length > 1 || cells[0] !== '') {
        yield { line, cells };
      }
    }
    this.rest = this.rest.slice(start);
    this.size = this.rest.length;
  }

  private rowAt(
    start: number,
    last: boolean,
  ): { readonly cells: readonly string[]; readonly end: number } | undefined {
    const newline = this.rest.indexOf('\n', start);
    if (newline === -1 && !last) {
      return undefined;
    }
    const end = newline === -1 ? this.rest.length : newline;
    const text = this.rest.slice(start, end);
    if (!text.includes(QUOTE)) {
      const cells = withoutReturn(text).split(this.limits.separator);
      return { cells, end: Math.min(end + 1, this.rest.length) };
    }
    return this.quotedRowAt(start, last);
  }

  private quotedRowAt(
    start: number,
    last: boolean,
  ): { readonly cells: readonly string[]; readonly end: number } | undefined {
    const { rest } = this;
    const cells: string[] = [];
    let at = start;
    for (;;) {
      const cell =
        rest[at] === QUOTE ? this.quotedCell(at) : this.plainCell(at);
      if (cell === undefined || (cell.end >= rest.length && !last)) {
        return undefined;
      }
      cells.push(cell.text);
      if (rest[cell.end] !== this.limits.separator) {
        return { cells, end: Math.min(cell.end + 1, rest.length) };
      }
      at = cell.end + 1;
    }
  }

  private plainCell(start: number): Cell {
    const end = this.cellEnd(start);
    const text = this.rest.slice(start, end);
    return {
      text:
        this.rest[end] === this.limits.separator ? text : withoutReturn(text),
      end,
    };
  }

  private quotedCell(start: number): Cell | undefined {
    const { rest } = this;
    let close = rest.indexOf(QUOTE, start + 1);
    while (close !== -1 && rest[close + 1] === QUOTE) {
      close = rest.indexOf(QUOTE, close + 2);
    }
    if (close === -1) {
      return undefined;
    }
    const end = this.cellEnd(close + 1);
    if (withoutReturn(rest.slice(close + 1, end)) !== '') {
      const line = this.line + newlinesIn(rest, start, close);
      throw new CsvError(line, 'Text follows a closing quote.');
    }
    const text = rest.slice(start + 1, close).replaceAll('""', QUOTE);
    return { text, end };
  }

  private cellEnd(start: number): number {
    const { rest } = this;
    const newline = rest.indexOf('\n', start);
    const limit = newline === -1 ? rest.length : newline;
    const separator = rest.indexOf(this.limits.separator, start);
    return separator === -1 ? limit : Math.min(separator, limit);
  }
}

function withoutReturn(text: string): string {
  return text.endsWith('\r') ? text.slice(0, -1) : text;
}

function newlinesIn(text: string, start: number, end: number): number {
  let count = 0;
  let at = text.indexOf('\n', start);
  while (at !== -1 && at < end) {
    count += 1;
    at = text.indexOf('\n', at + 1);
  }
  return count;
}
