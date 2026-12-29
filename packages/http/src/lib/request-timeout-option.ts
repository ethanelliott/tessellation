import { settings } from '@tessellation/core';

/** How long a request may take, for a route or a group. */
export interface RequestTimeoutOption {
  /**
   * How long the handler may take, middleware included, such as `"6m"`; then
   * 503, and the request's signal aborts. 0 is no limit. Defaults to what the
   * enclosing group says, or `http.requestTimeout`. Routes that stream an
   * `upload()` body have a limit only when they set one themselves.
   */
  requestTimeout?: settings.Duration;
}

export function ownRequestTimeout(
  { requestTimeout }: RequestTimeoutOption,
  where: string,
): number | undefined {
  return requestTimeout === undefined
    ? undefined
    : settings.toMilliseconds(requestTimeout, `requestTimeout of ${where}`);
}
