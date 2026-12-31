## 4.4.1 (2026-12-31)

This was a version bump only for http to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **core:** end work early when a signal aborts, with interruptible() ([#389](https://github.com/ethanelliott/tessellation/pull/389))

## 4.3.0 (2026-12-30)

### 🚀 Features

- **http:** let a route or a group set its own cors ([#384](https://github.com/ethanelliott/tessellation/pull/384))
- **http:** say whether a passkey is synced at login, and carry transports ([#383](https://github.com/ethanelliott/tessellation/pull/383))
- **http:** send forms with testClient() ([#382](https://github.com/ethanelliott/tessellation/pull/382))

### 🩹 Fixes

- **http:** make web push keys that always belong together ([#385](https://github.com/ethanelliott/tessellation/pull/385))

## 4.2.1 (2026-12-30)

This was a version bump only for http to align it with other projects, there were no code changes.

## 4.2.0 (2026-12-29)

### 🚀 Features

- **http:** let a route or a group set its own requestTimeout ([#371](https://github.com/ethanelliott/tessellation/pull/371))
- **http:** let proxy() read its target from the settings ([#363](https://github.com/ethanelliott/tessellation/pull/363))

### 🩹 Fixes

- **http:** return passkeys with a key that other libraries can read ([#370](https://github.com/ethanelliott/tessellation/pull/370))

## 4.1.1 (2026-12-29)

### 🩹 Fixes

- **http:** end event streams of stream() when the server shuts down ([#360](https://github.com/ethanelliott/tessellation/pull/360))

## 4.1.0 (2026-12-29)

### 🚀 Features

- **http:** send a value whenever it changes with events.watch() ([#353](https://github.com/ethanelliott/tessellation/pull/353))

### 🩹 Fixes

- **http:** run filters of streams and sockets for their own client ([#356](https://github.com/ethanelliott/tessellation/pull/356))
- **http:** refuse to start when a route repeats its group's parameter ([#352](https://github.com/ethanelliott/tessellation/pull/352))

# 4.0.0 (2026-12-28)

### 🚀 Features

- **core:** find missing providers before a request does ([#345](https://github.com/ethanelliott/tessellation/pull/345))
- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- **http:** serve stored files with ranges and caching, with storedFile() ([#342](https://github.com/ethanelliott/tessellation/pull/342))
- **http:** sign tokens in tests with testIssuer() ([#341](https://github.com/ethanelliott/tessellation/pull/341))
- ⚠️  **http:** make uWebSockets.js an optional peer dependency ([#332](https://github.com/ethanelliott/tessellation/pull/332))
- ⚠️  make mistakes loud and common code short ([#331](https://github.com/ethanelliott/tessellation/pull/331))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- **http:** make uWebSockets.js an optional peer dependency  ([#332](https://github.com/ethanelliott/tessellation/pull/332))
- make mistakes loud and common code short  ([#331](https://github.com/ethanelliott/tessellation/pull/331))

## 3.4.0 (2026-12-28)

### 🚀 Features

- **http:** let testClient() read a stream as it comes ([#329](https://github.com/ethanelliott/tessellation/pull/329))
- **http:** limit the body per route or group ([#327](https://github.com/ethanelliott/tessellation/pull/327))
- **http:** leave clients out of traces by user agent ([#320](https://github.com/ethanelliott/tessellation/pull/320))

## 3.3.0 (2026-12-27)

### 🚀 Features

- **http:** use Bun.serve on Bun ([#316](https://github.com/ethanelliott/tessellation/pull/316))

### 🩹 Fixes

- **http:** never change a stored part of a resumable upload ([#313](https://github.com/ethanelliott/tessellation/pull/313))
- **http:** keep one trace from filling the dashboard ([#311](https://github.com/ethanelliott/tessellation/pull/311))
- **http:** hold an idempotency key while its request runs ([#306](https://github.com/ethanelliott/tessellation/pull/306))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **http:** return the token that authenticated the request ([#284](https://github.com/ethanelliott/tessellation/pull/284))

### 🩹 Fixes

- **http:** limit the messages a WebSocket has handled at once ([#298](https://github.com/ethanelliott/tessellation/pull/298))
- **http:** limit the requests a connection can have running ([#297](https://github.com/ethanelliott/tessellation/pull/297))
- **http:** keep a limited number of web push tokens ([#296](https://github.com/ethanelliott/tessellation/pull/296))
- **http:** close the connections of clients that stop reading ([#290](https://github.com/ethanelliott/tessellation/pull/290))
- **http:** limit the validation issues in a reply ([#293](https://github.com/ethanelliott/tessellation/pull/293))

## 3.1.1 (2026-12-26)

### 🩹 Fixes

- **http:** keep the host of an upstream out of error responses ([#272](https://github.com/ethanelliott/tessellation/pull/272))
- **http:** leave the query of proxied requests out of traces ([#270](https://github.com/ethanelliott/tessellation/pull/270))
- **http:** limit how much memory kept idempotent responses take up ([#268](https://github.com/ethanelliott/tessellation/pull/268))
- **core:** limit how much memory the in-memory cache takes up ([#267](https://github.com/ethanelliott/tessellation/pull/267))
- **http:** stop one request from hanging a server that has a proxy ([#266](https://github.com/ethanelliott/tessellation/pull/266))
- **http:** count IPv6 clients by their /64 network in rate limits ([#261](https://github.com/ethanelliott/tessellation/pull/261))
- **http:** scope idempotency keys to the tenant ([#260](https://github.com/ethanelliott/tessellation/pull/260))
- **http:** keep the cached responses of tenants apart ([#259](https://github.com/ethanelliott/tessellation/pull/259))
- **http:** pass redirects of an upstream back instead of following them ([#257](https://github.com/ethanelliott/tessellation/pull/257))
- **http:** limit every multipart part that is read as a field ([#256](https://github.com/ethanelliott/tessellation/pull/256))
- **http:** drop the padding after a multipart boundary as it arrives ([#255](https://github.com/ethanelliott/tessellation/pull/255))
- **http:** refuse an empty certificate or key file ([#253](https://github.com/ethanelliott/tessellation/pull/253))
- **http:** refuse an undefined issuer or audience in jwtAuth() ([#251](https://github.com/ethanelliott/tessellation/pull/251))

## 3.1.0 (2026-12-26)

### 🚀 Features

- leave requests and background work out of traces ([#238](https://github.com/ethanelliott/tessellation/pull/238))
- **cli:** look for mistakes before production with doctor ([#235](https://github.com/ethanelliott/tessellation/pull/235))
- support Bun ([#246](https://github.com/ethanelliott/tessellation/pull/246))
- **http:** accept passkeys that another library registered ([#239](https://github.com/ethanelliott/tessellation/pull/239))
- **core:** export metrics as deltas over OTLP, with their unit ([#236](https://github.com/ethanelliott/tessellation/pull/236))
- **http:** let jwtAuth() require the type of a token ([#233](https://github.com/ethanelliott/tessellation/pull/233))
- **accounts:** let users make API keys ([#232](https://github.com/ethanelliott/tessellation/pull/232))

### 🩹 Fixes

- **http:** name the scheme in a 401 without credentials ([#241](https://github.com/ethanelliott/tessellation/pull/241))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **http:** record profiles in the dashboard ([#200](https://github.com/ethanelliott/tessellation/pull/200))
- **http:** web push notifications ([#198](https://github.com/ethanelliott/tessellation/pull/198))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **http:** serve web apps made with Vite ([#201](https://github.com/ethanelliott/tessellation/pull/201))
- **accounts:** add @tessellation/accounts for users and their passwords ([#188](https://github.com/ethanelliott/tessellation/pull/188))
- **http:** deliver webhooks and fetch URLs from users safely ([#187](https://github.com/ethanelliott/tessellation/pull/187))
- **http:** add policies for who may do what ([#186](https://github.com/ethanelliott/tessellation/pull/186))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **core:** presence across instances ([#195](https://github.com/ethanelliott/tessellation/pull/195))
- **http:** resumable uploads ([#196](https://github.com/ethanelliott/tessellation/pull/196))
- **core:** add encryption, tokens for links and signed URLs ([#181](https://github.com/ethanelliott/tessellation/pull/181))
- add feature flags ([#180](https://github.com/ethanelliott/tessellation/pull/180))
- **mcp:** add @tessellation/mcp to offer routes as tools ([#175](https://github.com/ethanelliott/tessellation/pull/175))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- add translations ([#178](https://github.com/ethanelliott/tessellation/pull/178))
- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- **http:** serve several API versions ([#171](https://github.com/ethanelliott/tessellation/pull/171))
- **http:** serve HTTPS and HTTP/2 ([#170](https://github.com/ethanelliott/tessellation/pull/170))
- **http:** cache responses ([#168](https://github.com/ethanelliott/tessellation/pull/168))
- **http:** follow live updates with the typed client ([#167](https://github.com/ethanelliott/tessellation/pull/167))
- **http:** sign in with passkeys ([#154](https://github.com/ethanelliott/tessellation/pull/154))
- **http:** sign users in with OAuth and OpenID Connect ([#153](https://github.com/ethanelliott/tessellation/pull/153))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **http:** verify and sign webhooks, and check one-time codes ([#152](https://github.com/ethanelliott/tessellation/pull/152))
- **http:** sign in with sessions and passwords, and issue JWTs ([#151](https://github.com/ethanelliott/tessellation/pull/151))
- **core:** run an application in several processes ([#147](https://github.com/ethanelliott/tessellation/pull/147))
- ⚠️  **http:** agree on WebSocket subprotocols and compare idempotent bodies ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **http:** compress streams and send precompressed static files ([#138](https://github.com/ethanelliott/tessellation/pull/138))
- **http:** add http.errors.stack to include stack traces in error responses in development ([#126](https://github.com/ethanelliott/tessellation/pull/126))
- **http:** add idempotent() middleware for Idempotency-Key, with a Redis store ([#121](https://github.com/ethanelliott/tessellation/pull/121))
- ⚠️  **http:** turn API docs off and time out handlers after 30s by default ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **http:** log a summary of the security settings on start ([#127](https://github.com/ethanelliott/tessellation/pull/127))
- **http:** add createClient(), a fetch client typed from the route tree ([#125](https://github.com/ethanelliott/tessellation/pull/125))
- **http:** stream multipart/form-data uploads part by part with Upload.parts() ([#120](https://github.com/ethanelliott/tessellation/pull/120))
- **http:** add csrf() middleware using Fetch Metadata ([#117](https://github.com/ethanelliott/tessellation/pull/117))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- ⚠️  **http:** test requests take query and json; check response JSON with a schema ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **core:** test applications serve HTTP in memory by default ([#92](https://github.com/ethanelliott/tessellation/pull/92))
- **http:** socket.subscribe() takes a filter; document WebSocket fan-out ([#91](https://github.com/ethanelliott/tessellation/pull/91))
- ⚠️  **http:** named rate limits, configurable from code and config ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- ⚠️  **http:** request.queryString; body limit set per request ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- ⚠️  **http:** immutable Reply; drop ok() and accepted(); redirect needs a status ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- ⚠️  **http:** place trees by listing them; parentParams replaces withParams ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- **http:** forMethods() scopes group middleware to methods ([#65](https://github.com/ethanelliott/tessellation/pull/65))
- **http:** named routes and urlFor() ([#64](https://github.com/ethanelliott/tessellation/pull/64))
- ⚠️  **http:** a handler can only return the statuses its route declares ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **http:** principal() is the one way to read the current principal ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- ⚠️  **http:** provideHttpMiddleware() is the one way to add global middleware ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  a testing kit: createTestApplication, testClient and app.get ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- ⚠️  **http:** WebSockets subscribe to core topics ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- ⚠️  **http:** shrink the error API to HttpError, six factories and mappers ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **core:** keep the injection context across awaits ([#38](https://github.com/ethanelliott/tessellation/pull/38))
- **http:** shed load with 503 and Retry-After while overloaded ([#36](https://github.com/ethanelliott/tessellation/pull/36))
- **http:** render HTML with an html tagged template ([#34](https://github.com/ethanelliott/tessellation/pull/34))
- **http:** add a reverse proxy ([#33](https://github.com/ethanelliott/tessellation/pull/33))
- **core:** in-process topics, for live state over SSE and WebSockets ([#29](https://github.com/ethanelliott/tessellation/pull/29))
- **http:** serve files and static directories ([#32](https://github.com/ethanelliott/tessellation/pull/32))
- **http:** stream request bodies with upload() ([#22](https://github.com/ethanelliott/tessellation/pull/22))
- **http:** close unresponsive WebSockets on node:http ([#21](https://github.com/ethanelliott/tessellation/pull/21))
- **http:** document error responses in OpenAPI ([#20](https://github.com/ethanelliott/tessellation/pull/20))
- **http:** streaming responses, server-sent events, and form and multipart bodies ([#19](https://github.com/ethanelliott/tessellation/pull/19))

### 🩹 Fixes

- **http:** keep the request's context in streams ([#177](https://github.com/ethanelliott/tessellation/pull/177))
- **http:** shed load while the event loop is blocked for long ([#174](https://github.com/ethanelliott/tessellation/pull/174))
- **http:** send only declared properties when a schema has dates ([#166](https://github.com/ethanelliott/tessellation/pull/166))
- ⚠️  **http:** project every response schema and close streams properly ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **http:** survive clients that disconnect while sending a body ([#132](https://github.com/ethanelliott/tessellation/pull/132))
- ⚠️  **http:** refuse CORS for any origin with credentials unless allowed explicitly ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **http:** do not follow symlinks out of a staticFiles() root ([#115](https://github.com/ethanelliott/tessellation/pull/115))
- ⚠️  **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth() ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- ⚠️  **http:** refuse WebSocket upgrades from other origins ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- **http:** refuse proxy paths that would leave the target ([#110](https://github.com/ethanelliott/tessellation/pull/110))
- **http:** refuse to inject HttpRequest outside a request ([#108](https://github.com/ethanelliott/tessellation/pull/108))
- **http:** give a badly encoded query string the invalid_query_encoding code ([#107](https://github.com/ethanelliott/tessellation/pull/107))
- ⚠️  **http:** HttpRequest keeps its id, proxy trust and response state private ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **http:** documentErrors() and auth markers no longer mutate middleware ([#52](https://github.com/ethanelliott/tessellation/pull/52))

### 🔥 Performance

- **http:** keep small static files in memory and encode live updates once ([#144](https://github.com/ethanelliott/tessellation/pull/144))
- **http:** answer synchronous handlers without timers or promises ([#143](https://github.com/ethanelliott/tessellation/pull/143))
- **http:** a faster request path ([#24](https://github.com/ethanelliott/tessellation/pull/24))

### ⚠️  Breaking Changes

- **http:** agree on WebSocket subprotocols and compare idempotent bodies  ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **http:** project every response schema and close streams properly  ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **http:** turn API docs off and time out handlers after 30s by default  ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **http:** refuse CORS for any origin with credentials unless allowed explicitly  ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth()  ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- **http:** refuse WebSocket upgrades from other origins  ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **http:** test requests take query and json; check response JSON with a schema  ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **http:** named rate limits, configurable from code and config  ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- **http:** request.queryString; body limit set per request  ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- **http:** immutable Reply; drop ok() and accepted(); redirect needs a status  ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- **http:** place trees by listing them; parentParams replaces withParams  ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- **http:** a handler can only return the statuses its route declares  ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **http:** principal() is the one way to read the current principal  ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- **http:** provideHttpMiddleware() is the one way to add global middleware  ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **http:** HttpRequest keeps its id, proxy trust and response state private  ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- a testing kit: createTestApplication, testClient and app.get  ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- **http:** WebSockets subscribe to core topics  ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- **http:** shrink the error API to HttpError, six factories and mappers  ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for http to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for http to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for http to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **http:** record profiles in the dashboard ([#200](https://github.com/ethanelliott/tessellation/pull/200))
- **http:** web push notifications ([#198](https://github.com/ethanelliott/tessellation/pull/198))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **http:** serve web apps made with Vite ([#201](https://github.com/ethanelliott/tessellation/pull/201))
- **accounts:** add @tessellation/accounts for users and their passwords ([#188](https://github.com/ethanelliott/tessellation/pull/188))
- **http:** deliver webhooks and fetch URLs from users safely ([#187](https://github.com/ethanelliott/tessellation/pull/187))
- **http:** add policies for who may do what ([#186](https://github.com/ethanelliott/tessellation/pull/186))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **core:** presence across instances ([#195](https://github.com/ethanelliott/tessellation/pull/195))
- **http:** resumable uploads ([#196](https://github.com/ethanelliott/tessellation/pull/196))
- **core:** add encryption, tokens for links and signed URLs ([#181](https://github.com/ethanelliott/tessellation/pull/181))
- add feature flags ([#180](https://github.com/ethanelliott/tessellation/pull/180))
- **mcp:** add @tessellation/mcp to offer routes as tools ([#175](https://github.com/ethanelliott/tessellation/pull/175))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- add translations ([#178](https://github.com/ethanelliott/tessellation/pull/178))
- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- **http:** serve several API versions ([#171](https://github.com/ethanelliott/tessellation/pull/171))
- **http:** serve HTTPS and HTTP/2 ([#170](https://github.com/ethanelliott/tessellation/pull/170))
- **http:** cache responses ([#168](https://github.com/ethanelliott/tessellation/pull/168))
- **http:** follow live updates with the typed client ([#167](https://github.com/ethanelliott/tessellation/pull/167))
- **http:** sign in with passkeys ([#154](https://github.com/ethanelliott/tessellation/pull/154))
- **http:** sign users in with OAuth and OpenID Connect ([#153](https://github.com/ethanelliott/tessellation/pull/153))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **http:** verify and sign webhooks, and check one-time codes ([#152](https://github.com/ethanelliott/tessellation/pull/152))
- **http:** sign in with sessions and passwords, and issue JWTs ([#151](https://github.com/ethanelliott/tessellation/pull/151))
- **core:** run an application in several processes ([#147](https://github.com/ethanelliott/tessellation/pull/147))
- ⚠️  **http:** agree on WebSocket subprotocols and compare idempotent bodies ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **http:** compress streams and send precompressed static files ([#138](https://github.com/ethanelliott/tessellation/pull/138))
- **http:** add http.errors.stack to include stack traces in error responses in development ([#126](https://github.com/ethanelliott/tessellation/pull/126))
- **http:** add idempotent() middleware for Idempotency-Key, with a Redis store ([#121](https://github.com/ethanelliott/tessellation/pull/121))
- ⚠️  **http:** turn API docs off and time out handlers after 30s by default ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **http:** log a summary of the security settings on start ([#127](https://github.com/ethanelliott/tessellation/pull/127))
- **http:** add createClient(), a fetch client typed from the route tree ([#125](https://github.com/ethanelliott/tessellation/pull/125))
- **http:** stream multipart/form-data uploads part by part with Upload.parts() ([#120](https://github.com/ethanelliott/tessellation/pull/120))
- **http:** add csrf() middleware using Fetch Metadata ([#117](https://github.com/ethanelliott/tessellation/pull/117))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- ⚠️  **http:** test requests take query and json; check response JSON with a schema ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **core:** test applications serve HTTP in memory by default ([#92](https://github.com/ethanelliott/tessellation/pull/92))
- **http:** socket.subscribe() takes a filter; document WebSocket fan-out ([#91](https://github.com/ethanelliott/tessellation/pull/91))
- ⚠️  **http:** named rate limits, configurable from code and config ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- ⚠️  **http:** request.queryString; body limit set per request ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- ⚠️  **http:** immutable Reply; drop ok() and accepted(); redirect needs a status ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- ⚠️  **http:** place trees by listing them; parentParams replaces withParams ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- **http:** forMethods() scopes group middleware to methods ([#65](https://github.com/ethanelliott/tessellation/pull/65))
- **http:** named routes and urlFor() ([#64](https://github.com/ethanelliott/tessellation/pull/64))
- ⚠️  **http:** a handler can only return the statuses its route declares ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **http:** principal() is the one way to read the current principal ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- ⚠️  **http:** provideHttpMiddleware() is the one way to add global middleware ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  a testing kit: createTestApplication, testClient and app.get ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- ⚠️  **http:** WebSockets subscribe to core topics ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- ⚠️  **http:** shrink the error API to HttpError, six factories and mappers ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **core:** keep the injection context across awaits ([#38](https://github.com/ethanelliott/tessellation/pull/38))
- **http:** shed load with 503 and Retry-After while overloaded ([#36](https://github.com/ethanelliott/tessellation/pull/36))
- **http:** render HTML with an html tagged template ([#34](https://github.com/ethanelliott/tessellation/pull/34))
- **http:** add a reverse proxy ([#33](https://github.com/ethanelliott/tessellation/pull/33))
- **core:** in-process topics, for live state over SSE and WebSockets ([#29](https://github.com/ethanelliott/tessellation/pull/29))
- **http:** serve files and static directories ([#32](https://github.com/ethanelliott/tessellation/pull/32))
- **http:** stream request bodies with upload() ([#22](https://github.com/ethanelliott/tessellation/pull/22))
- **http:** close unresponsive WebSockets on node:http ([#21](https://github.com/ethanelliott/tessellation/pull/21))
- **http:** document error responses in OpenAPI ([#20](https://github.com/ethanelliott/tessellation/pull/20))
- **http:** streaming responses, server-sent events, and form and multipart bodies ([#19](https://github.com/ethanelliott/tessellation/pull/19))

### 🩹 Fixes

- **http:** keep the request's context in streams ([#177](https://github.com/ethanelliott/tessellation/pull/177))
- **http:** shed load while the event loop is blocked for long ([#174](https://github.com/ethanelliott/tessellation/pull/174))
- **http:** send only declared properties when a schema has dates ([#166](https://github.com/ethanelliott/tessellation/pull/166))
- ⚠️  **http:** project every response schema and close streams properly ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **http:** survive clients that disconnect while sending a body ([#132](https://github.com/ethanelliott/tessellation/pull/132))
- ⚠️  **http:** refuse CORS for any origin with credentials unless allowed explicitly ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **http:** do not follow symlinks out of a staticFiles() root ([#115](https://github.com/ethanelliott/tessellation/pull/115))
- ⚠️  **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth() ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- ⚠️  **http:** refuse WebSocket upgrades from other origins ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- **http:** refuse proxy paths that would leave the target ([#110](https://github.com/ethanelliott/tessellation/pull/110))
- **http:** refuse to inject HttpRequest outside a request ([#108](https://github.com/ethanelliott/tessellation/pull/108))
- **http:** give a badly encoded query string the invalid_query_encoding code ([#107](https://github.com/ethanelliott/tessellation/pull/107))
- ⚠️  **http:** HttpRequest keeps its id, proxy trust and response state private ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **http:** documentErrors() and auth markers no longer mutate middleware ([#52](https://github.com/ethanelliott/tessellation/pull/52))

### 🔥 Performance

- **http:** keep small static files in memory and encode live updates once ([#144](https://github.com/ethanelliott/tessellation/pull/144))
- **http:** answer synchronous handlers without timers or promises ([#143](https://github.com/ethanelliott/tessellation/pull/143))
- **http:** a faster request path ([#24](https://github.com/ethanelliott/tessellation/pull/24))

### ⚠️  Breaking Changes

- **http:** agree on WebSocket subprotocols and compare idempotent bodies  ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **http:** project every response schema and close streams properly  ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **http:** turn API docs off and time out handlers after 30s by default  ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **http:** refuse CORS for any origin with credentials unless allowed explicitly  ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth()  ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- **http:** refuse WebSocket upgrades from other origins  ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **http:** test requests take query and json; check response JSON with a schema  ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **http:** named rate limits, configurable from code and config  ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- **http:** request.queryString; body limit set per request  ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- **http:** immutable Reply; drop ok() and accepted(); redirect needs a status  ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- **http:** place trees by listing them; parentParams replaces withParams  ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- **http:** a handler can only return the statuses its route declares  ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **http:** principal() is the one way to read the current principal  ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- **http:** provideHttpMiddleware() is the one way to add global middleware  ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **http:** HttpRequest keeps its id, proxy trust and response state private  ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- a testing kit: createTestApplication, testClient and app.get  ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- **http:** WebSockets subscribe to core topics  ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- **http:** shrink the error API to HttpError, six factories and mappers  ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## Before 3.0.0

The packages share one version. Releases before 3.0.0 are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
