# Security

What Tessellation does for you, what it leaves to you, and the settings to
check before an application faces the internet. The
[checklist](#checklist) at the end sums it up.

## On by default

- **Security headers** on every response: `x-content-type-options: nosniff`,
  `x-frame-options: DENY`, `referrer-policy: no-referrer` and
  `cross-origin-opener-policy: same-origin`.
  `strict-transport-security` and `content-security-policy` are off until you
  set them, because they depend on how the app is served.
- **Validation** of params, query and body against the route's schemas, before
  the handler runs. Invalid requests get a 400 that lists the issues, up to
  100 of them.
- **Response schemas** send only the properties they declare, so a field added
  to a row (a password hash, an internal note) does not leak by default.
- **Body limit** of `1mb`, checked while the body arrives, not after.
- **Problem details** for errors: a 500 says "Internal Server Error" and
  nothing more. The error and its causes go to the log.
- **Cookies** are `HttpOnly`, `Secure`, `SameSite=Lax` and `Path=/` unless
  you say otherwise.
- **Log redaction** of fields such as `authorization`, `cookie`, `password`,
  `token` and `api_key`, at any depth, and of JWTs and passwords in connection
  strings and URLs.
- **Request timeout** of `30s`: a handler still running then answers 503, and
  the request's `signal` aborts.
- **API docs** (Swagger UI and the OpenAPI document) are off until
  `http.docs.enabled: true`.
- **WebSocket upgrades** from other sites' pages are refused.
- **CORS** refuses to start with any origin (`*`) and credentials together.
- **SQL templates** pass every interpolated value as a parameter:
  ``db.many(sql`select * from notes where id = ${id}`)`` cannot be injected.
- **Health probes and metrics** listen on their own port (8081), apart from
  the API.

## Before going to production

### Proxies and HTTPS

Serve production traffic over HTTPS, from a proxy or from the application itself
with [`http.tls`](../packages/http/README.md#https-and-http2).

Behind a load balancer or reverse proxy, set `http.trustProxy` to the number
of proxies in front of the app. The client IP, which rate limits and logs
use, then comes from `x-forwarded-for`. Leave it at `0` when clients connect
directly: otherwise anyone can choose the IP they are counted as.

Once the site is only served over HTTPS, turn on HSTS:

```yaml
http:
  trustProxy: 1
  securityHeaders:
    hsts: 180d
    contentSecurityPolicy: "default-src 'none'; frame-ancestors 'none'"
```

An API that only returns JSON can use the strict CSP above. An app that also
serves pages needs a policy that allows its own scripts and styles.

### Timeouts and limits

`http.requestTimeout` is `30s` by default, so a slow handler or a hung
dependency answers 503 and aborts the request's `signal` instead of holding
the connection. Lower it for an API that should answer quickly (`0` turns it
off):

```yaml
http:
  requestTimeout: 10s
  bodyLimit: 256kb
  receiveTimeout: 1m
  websocket: { maxPayload: 64kb }
```

- A route or a group that waits for something slow sets its own
  `requestTimeout`, so keep this one short.
- `bodyLimit` applies to JSON and form bodies. A route or a group that takes
  more sets its own `bodyLimit`, so keep this one small. `upload({ limit })`
  sets the limit for a streamed upload, and `z.file().max()` for a file in a form.
- `websocket.maxRunning` is how many messages of one connection are handled at
  the same time, 100 by default. The others wait.
- `headersTimeout` and `receiveTimeout` stop clients that send a request very
  slowly (node transport).
- A connection may have 256 requests waiting for their answers. One that sends
  more, or keeps cancelling them over HTTP/2, is closed (node transport;
  uWebSockets.js takes them one at a time).
- `sendTimeout` closes the connection of a client that stops reading a response,
  which would otherwise hold it in memory (node transport; uWebSockets.js has a
  limit of its own).
- [Load shedding](../packages/http#load-shedding) answers 503 while the event
  loop or memory is overloaded, instead of falling over.

### Rate limits

Set a global limit, and tighter named limits on expensive or sensitive
routes such as login:

```yaml
http:
  rateLimits:
    global: { limit: 600, window: 1m }
    login: { limit: 5, window: 1m }
```

```ts
r.post('/login', {
  middleware: [rateLimit({ limit: 5, window: '1m', name: 'login' })],
  handler,
});
```

Counts are kept in memory, per instance: with three replicas, a client gets
up to three times the limit. To share counts, provide `RedisRateLimitStore`
from `@tessellation/redis`:
`provide(RATE_LIMIT_STORE, { useClass: RedisRateLimitStore })`.

Clients are counted by IP, which needs `trustProxy` to be right. IPv6
addresses count by their /64 network, since one client has all of it. A named
limit can count by the authenticated caller instead, with `by: principal`;
the global limit runs before authentication, so it counts by IP.

### Authentication and authorization

`provideAuth()` takes strategies, tried in order: `sessionAuth()`, `apiKeyAuth()`,
`jwtAuth()`, or your own `AuthStrategy`. Authentication only identifies the caller.
Routes still have to require it:

```ts
routes('/admin', { middleware: [requireRoles('admin')] }, (r) => [...]);
routes(
  '/projects',
  { middleware: [forMethods(WRITE_METHODS, authenticated())] },
  (r) => [...],
);
```

- Check ownership in the handler or a service, not just the role: "is this
  project yours?" is a question about data, so `authorize()` or the query
  itself answers it.
- With `jwtAuth()`, always set `audience`, and `issuer` when tokens come from
  an identity provider. Without `audience`, a token minted for another of
  your services is accepted here. Prefer `jwksUrl` to a shared `secret`:
  keys then rotate without a deploy. Tokens without `exp` are refused; set
  `maxAge` to also refuse tokens issued too long ago.
- When `audience` and `issuer` come from your own config section, declare them
  with `settings.string().required()`, so that a typo in a config file is
  reported with the other settings. `jwtAuth()` throws when it gets `undefined`
  for either; leave the option out to accept any value.
- Set `type: 'at+jwt'` when your identity provider marks its access tokens with
  that `typ` header. Otherwise its id tokens, signed with the same key, are
  accepted too wherever `audience` is the client id.
- Record sign-ins, changes of roles and other sensitive actions with
  [`audit()`](../packages/core/README.md#audit-log).
- Keep API keys in secret files (see [Secrets](#secrets)), and give each client
  its own key, so one can be revoked.

### Cross-site requests

**CORS** is off until `http.cors.origins` lists origins. List them exactly.
`*` with `credentials: true` would let any website make requests with your
users' cookies, so the server refuses to start like that unless
`http.cors.allowAnyOriginWithCredentials` is set. When some routes are for other
sites and others aren't, give those that are a
[`cors` of their own](../packages/http#calls-from-other-sites), rather than all
routes the widest one.

**CSRF** matters when the browser authenticates for the user, with cookies.
`SameSite=Lax` cookies are not sent on cross-site `POST`, `PUT`, `PATCH` or
`DELETE`, which stops most attacks. Older browsers, and requests from a
sibling subdomain, still need a check. `csrf()` refuses cross-origin writes,
using the `Sec-Fetch-Site` header browsers send (or `Origin`, from older
ones):

```ts
provideHttpMiddleware(csrf({ origins: ['https://admin.example.com'] }));
```

APIs authenticated with an `Authorization` header or API key don't need
this: browsers never add those headers on their own.

**WebSockets** are not covered by CORS: a page on any site can open a socket
to your server, and the browser sends your cookies with it. The upgrade is
refused with 403 unless its `Origin` is the server's own host or is listed in
`http.websocket.origins`, which defaults to `http.cors.origins`.

### URLs from users

A request to a URL that a user chose can reach what only your servers can.
Send it with [`publicFetch()`](../packages/core#urls-from-users), which refuses
private addresses. `sendWebhook()` does so by itself.

### Errors, docs and logs

- Keep `http.errors.exposeInternal` and `http.errors.stack` off in
  production: they put internal error messages and stacks, which can name
  hosts, tables, files and values, in responses. The server warns when it
  starts with either on.
- Swagger UI and the OpenAPI document are off by default. Turn them on with
  `http.docs.enabled: true` in development, and in production only when the
  API is meant to be public.
- Add your own sensitive field names to `logging.redact.keys`. Don't log whole
  request bodies or rows that may hold personal data.

### Check what you deployed

On start, the server logs one `HTTP security settings` line: CORS origins,
docs, authentication, `trustProxy`, security headers, the request timeout,
the body limit, the global rate limit and the error settings. Read it in the
first deploy's logs: a wrong profile shows up there.

### Secrets

Read secrets from files mounted by the platform, not from the config files in
the repository, and not from environment variables when you can avoid it
(they leak into crash reports and child processes):

```yaml
postgres:
  url: ${file:/var/run/secrets/database/url}
auth:
  apiKeys:
    ada: ${file:/var/run/secrets/api-keys/ada}
```

In your own config sections, declare these values with `settings.secret()`.
They parse to a `Secret`, which prints as `[Redacted]` in logs, JSON and
`console.log()`; call `reveal()` where the value is used. Connection strings,
JWTs and passwords in URLs are redacted from logs whatever their field name.

Config errors name the setting and where it came from, never its value.

Text that has to stay secret in the database, such as a tax number or another
service's token, can be stored with
[`Encryption`](../packages/core#encryption-and-tokens). A copy of the database
is then useless without `encryption.keys`. Keep the keys apart from the
backups, and keep a copy of them: without the key the text is lost.

### The health port

The health server answers `/livez`, `/readyz` and `/metrics` without
authentication. Expose port 8081 to the platform's probes and to Prometheus,
not to the internet. Bind it to an internal interface with `health.host` if
the network does not separate them.

## Checklist

`tessellation doctor` looks at much of this list for you, with your production
settings. See [its checks](../packages/cli#tessellation-doctor).

- [ ] `http.trustProxy` matches the number of proxies in front of the app.
- [ ] HSTS on when served over HTTPS only; a CSP set.
- [ ] `http.requestTimeout` fits the routes (`30s` by default); body and
      upload limits fit them too.
- [ ] A global rate limit, and a tighter one on login and other costly routes;
      `RedisRateLimitStore` as the `RATE_LIMIT_STORE` with more than one
      instance.
- [ ] Every route that changes data requires authentication; ownership is
      checked in the handler or the query.
- [ ] `jwtAuth()` has `audience` (and `issuer`), and `type` if the identity
      provider marks its access tokens.
- [ ] CORS origins listed exactly; `csrf()` for cookie sessions; other sites
      that open sockets listed in `http.websocket.origins`.
- [ ] `http.errors.exposeInternal` and `http.errors.stack` off, and
      `http.docs.enabled` off unless the API is public, in the production profile.
- [ ] Secrets come from `${file:...}`; extra sensitive fields are in
      `logging.redact.keys`.
- [ ] The health port is reachable by probes and metrics scrapers only.
- [ ] The `HTTP security settings` line in the first deploy's logs shows what
      you expect.
