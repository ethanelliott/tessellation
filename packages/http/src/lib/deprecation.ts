import { mergeLink } from './headers.js';
import type { Reply } from './reply.js';

/** Tells clients that something will go away: sent as `deprecation`, `sunset` and `link` headers. */
export interface Deprecation {
  /** When it was, or will be, deprecated: a `Date`, or text such as `2026-10-01`. */
  since: Date | string;
  /** When it stops working. */
  sunset?: Date | string;
  /** A page that says what to use instead. */
  link?: string;
}

export type Deprecate = (reply: Reply) => Reply;

export function deprecate(
  what: string,
  { since, sunset, link }: Deprecation,
): Deprecate {
  const deprecation = `@${Math.floor(time(since, what) / 1000)}`;
  const gone =
    sunset === undefined
      ? undefined
      : new Date(time(sunset, what)).toUTCString();
  return (reply) => {
    if (Object.hasOwn(reply.headers, 'deprecation')) {
      return reply;
    }
    let marked = reply.header('deprecation', deprecation);
    if (gone !== undefined) {
      marked = marked.header('sunset', gone);
    }
    return link === undefined
      ? marked
      : marked.header(
          'link',
          mergeLink(marked.headers['link'], `<${link}>; rel="deprecation"`),
        );
  };
}

function time(value: Date | string, what: string): number {
  const parsed = new Date(value).getTime();
  if (Number.isNaN(parsed)) {
    throw new TypeError(
      `${what} is deprecated with "${String(value)}", which is not a date.`,
    );
  }
  return parsed;
}
