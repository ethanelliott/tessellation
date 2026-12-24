import { BlockList, isIP } from 'node:net';

import { inject } from '@tessellation/core';

import { annotate } from '../annotate.js';
import { forbidden } from '../errors.js';
import type { HttpRequest } from '../request.js';
import type { Middleware } from '../routes.js';
import { UNLOGGED } from '../separate-routes.js';
import { DashboardConfig } from './config.js';
import { CONTENT_SECURITY_POLICY } from './layout.js';

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-real-ip', 'via'];

export const guard: Middleware = annotate(
  async ({ request }, next) => {
    if (!fromOwnPages(request)) {
      throw forbidden('Other sites may not read or use the dashboard.', {
        code: 'cross_origin_request',
      });
    }
    if (inject(DashboardConfig).localOnly && !isLocal(request)) {
      throw forbidden(
        'The dashboard only answers the machine it runs on, at localhost. Set dashboard.localOnly to false to open it to others.',
        { code: 'dashboard_local_only' },
      );
    }
    const page = await next();
    return page
      .header('content-security-policy', CONTENT_SECURITY_POLICY)
      .header('cache-control', 'no-store');
  },
  { [UNLOGGED]: true },
);

function fromOwnPages(request: HttpRequest): boolean {
  const site = request.header('sec-fetch-site');
  if (site !== undefined) {
    return site === 'same-origin' || site === 'none';
  }
  const origin = request.header('origin');
  return (
    origin === undefined ||
    (URL.canParse(origin) &&
      new URL(origin).host === request.header('host')?.toLowerCase())
  );
}

function isLocal(request: HttpRequest): boolean {
  const { host } = request.headers;
  return (
    isLoopback(request.remoteAddress) &&
    (host === undefined || isLocalHost(host)) &&
    FORWARDED.every((name) => request.header(name) === undefined)
  );
}

function isLoopback(address: string): boolean {
  const version = isIP(address);
  return (
    version !== 0 && LOOPBACK.check(address, version === 4 ? 'ipv4' : 'ipv6')
  );
}

function isLocalHost(host: string): boolean {
  if (!URL.canParse(`http://${host}`)) {
    return false;
  }
  const { hostname } = new URL(`http://${host}`);
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    isLoopback(hostname.replace(/^\[|\]$/g, ''))
  );
}
