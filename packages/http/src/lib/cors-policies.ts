import type { CompiledRoute } from './compile.js';
import { corsPolicy } from './cors-option.js';
import type { CorsPolicy } from './cors.js';
import type { Reply } from './reply.js';
import type { HttpRequest } from './request.js';
import type { RouteTable } from './route-table.js';

export class CorsPolicies {
  private readonly general: CorsPolicy;
  private readonly active: boolean;

  constructor(
    private readonly table: RouteTable,
    routes: readonly CompiledRoute[],
    general: CorsPolicy | undefined,
  ) {
    this.general = general ?? corsPolicy(false, 'the application');
    this.active =
      this.general.enabled ||
      routes.some((route) => route.cors?.enabled === true);
  }

  apply(
    request: HttpRequest,
    response: Reply,
    route: CompiledRoute | undefined,
  ): Reply {
    if (!this.active) {
      return response;
    }
    const policy =
      route === undefined ? this.at(request) : this.policyOf(route);
    return policy.enabled ? policy.apply(request, response) : response;
  }

  preflight(request: HttpRequest): Reply | undefined {
    if (!this.active || !this.general.isPreflight(request)) {
      return undefined;
    }
    const places = this.table.routesAt(request.path);
    if (places.length === 0) {
      return undefined;
    }
    const method = request.headers['access-control-request-method'];
    const asked = places.filter((place) => place.method === method);
    const policy = this.strictest(
      request,
      (asked.length > 0 ? asked : places).map(({ route }) => route),
    );
    if (!policy.enabled) {
      return undefined;
    }
    const others = new Set(
      places
        .filter(({ route }) => this.policyOf(route) !== policy)
        .map((place) => place.method),
    );
    const methods = places
      .map((place) => place.method)
      .filter((name) => !others.has(name));
    return policy.preflight(request, [...new Set(methods)].sort());
  }

  private at(request: HttpRequest): CorsPolicy {
    const places = this.table.routesAt(request.path);
    return this.strictest(
      request,
      places.map(({ route }) => route),
    );
  }

  private policyOf(route: CompiledRoute): CorsPolicy {
    return route.cors ?? this.general;
  }

  private strictest(
    { headers }: HttpRequest,
    routes: readonly CompiledRoute[],
  ): CorsPolicy {
    const policies = routes.map((route) => this.policyOf(route));
    const origin = headers['origin'] ?? '';
    return (
      policies.find((policy) => !policy.allows(origin)) ??
      policies.find((policy) => !policy.credentials) ??
      policies.at(0) ??
      this.general
    );
  }
}

export function opensToAnyWebsite(routes: readonly CompiledRoute[]): string[] {
  return ownPolicies(routes)
    .filter((cors) => cors.allowsAnyOriginWithCredentials)
    .map(({ name }) => name);
}

export function ownPolicies(routes: readonly CompiledRoute[]): CorsPolicy[] {
  return [
    ...new Set(
      routes.map(({ cors }) => cors).filter((cors) => cors !== undefined),
    ),
  ];
}
