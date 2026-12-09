import { forbidden } from './errors.js';
import { OriginList } from './origins.js';
import type { HttpRequest } from './request.js';

export class WebSocketOrigins {
  private readonly allowed: OriginList;

  constructor(
    origins: readonly string[],
    private readonly trustProxy: number,
  ) {
    this.allowed = new OriginList(origins);
  }

  check(request: HttpRequest): void {
    const origin = request.headers['origin'];
    if (
      origin === undefined ||
      this.allowed.matches(origin) ||
      this.sameHost(origin, request)
    ) {
      return;
    }
    throw forbidden(`The origin ${origin} may not open WebSockets here.`, {
      code: 'origin_not_allowed',
    });
  }

  private sameHost(origin: string, request: HttpRequest): boolean {
    const host = this.hostOf(request);
    return (
      host !== undefined &&
      URL.canParse(origin) &&
      new URL(origin).host.toLowerCase() === host.toLowerCase()
    );
  }

  private hostOf(request: HttpRequest): string | undefined {
    const forwarded =
      this.trustProxy > 0
        ? request.headers['x-forwarded-host']?.split(',')[0]?.trim()
        : undefined;
    return forwarded === undefined || forwarded === ''
      ? request.headers['host']
      : forwarded;
  }
}
