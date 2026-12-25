import { type HttpRequest, requestState } from './request.js';

export function requestHost(request: HttpRequest): string | undefined {
  const forwarded =
    requestState(request).trustedProxies > 0
      ? request.header('x-forwarded-host')?.split(',').at(0)?.trim()
      : undefined;
  return (forwarded ?? request.header('host'))?.toLowerCase();
}
