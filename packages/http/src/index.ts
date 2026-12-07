export { apiKeyAuth, type ApiKeyAuthOptions } from './lib/auth/api-key.js';
export {
  type JsonWebKey,
  jwtAuth,
  type JwtAuthOptions,
  type JwtClaims,
} from './lib/auth/jwt.js';
export {
  authenticated,
  authorize,
  provideAuth,
  requireRoles,
} from './lib/auth/provide-auth.js';
export {
  AUTH_STRATEGIES,
  type AuthStrategy,
  CurrentPrincipal,
  type Principal,
  principal,
  requirePrincipal,
} from './lib/auth/strategy.js';
export {
  type CompressionOptions,
  Compressor,
  type Encoding,
} from './lib/compression.js';
export { HttpConfig, type HttpSettings } from './lib/config.js';
export {
  type CookieOptions,
  parseCookies,
  serializeCookie,
} from './lib/cookies.js';
export { type CorsOptions, CorsPolicy } from './lib/cors.js';
export {
  type DocumentedError,
  type DocumentedErrors,
  type DocumentedHeader,
  documentErrors,
} from './lib/documented-errors.js';
export {
  badGateway,
  badRequest,
  conflict,
  type ErrorMapper,
  errorReply,
  type ErrorReplyOptions,
  forbidden,
  gatewayTimeout,
  gone,
  HTTP_ERROR_MAPPERS,
  HttpError,
  type HttpErrorOptions,
  internalError,
  isProblem,
  mapError,
  methodNotAllowed,
  notFound,
  problem,
  type ProblemCause,
  type ProblemDetails,
  provideErrorMappers,
  replyError,
  serviceUnavailable,
  toHttpError,
  tooManyRequests,
  unauthorized,
  unprocessable,
} from './lib/errors.js';
export { file, FileBody, type FileOptions } from './lib/files/file.js';
export {
  staticFiles,
  type StaticFilesOptions,
} from './lib/files/static-files.js';
export { html, Html } from './lib/html.js';
export {
  forward,
  type ForwardContext,
  type ForwardOptions,
  proxy,
  type ProxyOptions,
} from './lib/proxy.js';
export {
  MemoryRateLimitStore,
  RATE_LIMIT_STORE,
  rateLimit,
  type RateLimitHit,
  type RateLimitOptions,
  type RateLimitStore,
} from './lib/rate-limit.js';
export {
  accepted,
  created,
  noContent,
  ok,
  redirect,
  Reply,
  reply,
} from './lib/reply.js';
export {
  HttpRequest,
  type OutgoingResponse,
  type ResponseSink,
  type ResponseStream,
} from './lib/request.js';
export {
  type BodyType,
  type GroupDefinition,
  type GroupOptions,
  type HandlerResult,
  type HttpMethod,
  type Middleware,
  type MiddlewareContext,
  type PathParams,
  type RawQuery,
  type RequestContext,
  RouteBuilder,
  type RouteDefinition,
  type RouteDocs,
  type RouteNode,
  type RouteOptions,
  routes,
  type RouteTree,
  type WebSocketRouteOptions,
} from './lib/routes.js';
export {
  type SecurityHeaderOptions,
  securityHeaders,
} from './lib/security-headers.js';
export {
  HTTP_MIDDLEWARE,
  HTTP_OPTIONS,
  type HttpOptions,
  HttpServer,
  provideHttp,
  provideHttpMiddleware,
} from './lib/server.js';
export {
  encodeEvent,
  type EventSink,
  type ServerSentEvent,
  sse,
  type SseOptions,
  stream,
  StreamBody,
  type StreamChunk,
  type StreamOptions,
} from './lib/streaming.js';
export type { TestRequestInit, TestResponse } from './lib/testing.js';
export { nodeTransport } from './lib/transports/node.js';
export type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
} from './lib/transports/transport.js';
export { uwsTransport } from './lib/transports/uws.js';
export {
  upload,
  Upload,
  UploadBody,
  type UploadOptions,
} from './lib/upload.js';
export type {
  TransportSocket,
  WebSocket,
  WebSocketHandlers,
} from './lib/websocket.js';
