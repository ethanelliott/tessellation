## 3.0.0-rc.3 (2026-12-26)

### 🩹 Fixes

- install the types of the database drivers with postgres and oracle ([#217](https://github.com/ethanelliott/tessellation/pull/217))

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

### 🩹 Fixes

- **cli:** turn on Swagger UI and the dashboard in new applications ([#212](https://github.com/ethanelliott/tessellation/pull/212))

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- run jobs on one replica only ([#16](https://github.com/ethanelliott/tessellation/pull/16))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  defineDatabase() for several databases per app ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- ⚠️  a testing kit: createTestApplication, testClient and app.get ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- add translations ([#178](https://github.com/ethanelliott/tessellation/pull/178))
- add feature flags ([#180](https://github.com/ethanelliott/tessellation/pull/180))
- **accounts:** add @tessellation/accounts for users and their passwords ([#188](https://github.com/ethanelliott/tessellation/pull/188))
- **admin:** add @tessellation/admin, an admin site made from tables ([#204](https://github.com/ethanelliott/tessellation/pull/204))
- **bullmq:** add @tessellation/bullmq for background jobs ([#10](https://github.com/ethanelliott/tessellation/pull/10))
- ⚠️  **bullmq:** provideWorker takes one object; stop re-exporting Job ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- **cli:** add @tessellation/cli with tessellation new and tessellation dev ([#129](https://github.com/ethanelliott/tessellation/pull/129))
- **cli:** generate tables and routes ([#173](https://github.com/ethanelliott/tessellation/pull/173))
- **core:** HTTP clients with timeouts, retries, tracing and metrics ([#28](https://github.com/ethanelliott/tessellation/pull/28))
- **core:** export logs and metrics over OTLP ([#30](https://github.com/ethanelliott/tessellation/pull/30))
- **core:** in-process topics, for live state over SSE and WebSockets ([#29](https://github.com/ethanelliott/tessellation/pull/29))
- **core:** circuit breaker for HttpClient ([#37](https://github.com/ethanelliott/tessellation/pull/37))
- **core:** keep the injection context across awaits ([#38](https://github.com/ethanelliott/tessellation/pull/38))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **core:** one registration rule for define*: configured things are provided ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- ⚠️  **core:** one service name, one otel section, and the OTEL_* variables ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- **core:** topics.backend picks local or redis, chosen by config ([#90](https://github.com/ethanelliott/tessellation/pull/90))
- **core:** test applications serve HTTP in memory by default ([#92](https://github.com/ethanelliott/tessellation/pull/92))
- **core:** test applications serve health probes on a free local port ([#97](https://github.com/ethanelliott/tessellation/pull/97))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- ⚠️  **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- **core:** add Cache with single-flight getOrSet, and a Redis backend in @tessellation/redis ([#119](https://github.com/ethanelliott/tessellation/pull/119))
- **core:** tag cache entries and serve stale values while refreshing ([#140](https://github.com/ethanelliott/tessellation/pull/140))
- **core:** run an application in several processes ([#147](https://github.com/ethanelliott/tessellation/pull/147))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **core:** limit concurrent requests of HTTP clients ([#169](https://github.com/ethanelliott/tessellation/pull/169))
- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- **core:** apply config changes without a restart ([#179](https://github.com/ethanelliott/tessellation/pull/179))
- **core:** add encryption, tokens for links and signed URLs ([#181](https://github.com/ethanelliott/tessellation/pull/181))
- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **core:** add retry(), concurrently() and Loader ([#183](https://github.com/ethanelliott/tessellation/pull/183))
- **core:** presence across instances ([#195](https://github.com/ethanelliott/tessellation/pull/195))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **core:** error reporting ([#199](https://github.com/ethanelliott/tessellation/pull/199))
- **core:** run work on other threads ([#184](https://github.com/ethanelliott/tessellation/pull/184))
- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- ⚠️  **db:** one() expects at most one row; first() takes the first ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** streaming responses, server-sent events, and form and multipart bodies ([#19](https://github.com/ethanelliott/tessellation/pull/19))
- **http:** document error responses in OpenAPI ([#20](https://github.com/ethanelliott/tessellation/pull/20))
- **http:** close unresponsive WebSockets on node:http ([#21](https://github.com/ethanelliott/tessellation/pull/21))
- **http:** stream request bodies with upload() ([#22](https://github.com/ethanelliott/tessellation/pull/22))
- **http:** serve files and static directories ([#32](https://github.com/ethanelliott/tessellation/pull/32))
- **http:** add a reverse proxy ([#33](https://github.com/ethanelliott/tessellation/pull/33))
- **http:** render HTML with an html tagged template ([#34](https://github.com/ethanelliott/tessellation/pull/34))
- **http:** shed load with 503 and Retry-After while overloaded ([#36](https://github.com/ethanelliott/tessellation/pull/36))
- ⚠️  **http:** shrink the error API to HttpError, six factories and mappers ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- ⚠️  **http:** WebSockets subscribe to core topics ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- ⚠️  **http:** provideHttpMiddleware() is the one way to add global middleware ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- ⚠️  **http:** principal() is the one way to read the current principal ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **http:** a handler can only return the statuses its route declares ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- **http:** named routes and urlFor() ([#64](https://github.com/ethanelliott/tessellation/pull/64))
- **http:** forMethods() scopes group middleware to methods ([#65](https://github.com/ethanelliott/tessellation/pull/65))
- ⚠️  **http:** place trees by listing them; parentParams replaces withParams ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- ⚠️  **http:** immutable Reply; drop ok() and accepted(); redirect needs a status ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- ⚠️  **http:** request.queryString; body limit set per request ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- ⚠️  **http:** named rate limits, configurable from code and config ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- **http:** socket.subscribe() takes a filter; document WebSocket fan-out ([#91](https://github.com/ethanelliott/tessellation/pull/91))
- ⚠️  **http:** test requests take query and json; check response JSON with a schema ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **http:** add csrf() middleware using Fetch Metadata ([#117](https://github.com/ethanelliott/tessellation/pull/117))
- **http:** stream multipart/form-data uploads part by part with Upload.parts() ([#120](https://github.com/ethanelliott/tessellation/pull/120))
- **http:** add createClient(), a fetch client typed from the route tree ([#125](https://github.com/ethanelliott/tessellation/pull/125))
- **http:** log a summary of the security settings on start ([#127](https://github.com/ethanelliott/tessellation/pull/127))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- ⚠️  **http:** turn API docs off and time out handlers after 30s by default ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- **http:** add idempotent() middleware for Idempotency-Key, with a Redis store ([#121](https://github.com/ethanelliott/tessellation/pull/121))
- **http:** add http.errors.stack to include stack traces in error responses in development ([#126](https://github.com/ethanelliott/tessellation/pull/126))
- **http:** compress streams and send precompressed static files ([#138](https://github.com/ethanelliott/tessellation/pull/138))
- ⚠️  **http:** agree on WebSocket subprotocols and compare idempotent bodies ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **http:** sign in with sessions and passwords, and issue JWTs ([#151](https://github.com/ethanelliott/tessellation/pull/151))
- **http:** verify and sign webhooks, and check one-time codes ([#152](https://github.com/ethanelliott/tessellation/pull/152))
- **http:** sign users in with OAuth and OpenID Connect ([#153](https://github.com/ethanelliott/tessellation/pull/153))
- **http:** sign in with passkeys ([#154](https://github.com/ethanelliott/tessellation/pull/154))
- **http:** follow live updates with the typed client ([#167](https://github.com/ethanelliott/tessellation/pull/167))
- **http:** cache responses ([#168](https://github.com/ethanelliott/tessellation/pull/168))
- **http:** serve HTTPS and HTTP/2 ([#170](https://github.com/ethanelliott/tessellation/pull/170))
- **http:** serve several API versions ([#171](https://github.com/ethanelliott/tessellation/pull/171))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- **http:** resumable uploads ([#196](https://github.com/ethanelliott/tessellation/pull/196))
- **http:** add policies for who may do what ([#186](https://github.com/ethanelliott/tessellation/pull/186))
- **http:** deliver webhooks and fetch URLs from users safely ([#187](https://github.com/ethanelliott/tessellation/pull/187))
- **http:** serve web apps made with Vite ([#201](https://github.com/ethanelliott/tessellation/pull/201))
- **http:** web push notifications ([#198](https://github.com/ethanelliott/tessellation/pull/198))
- **http:** record profiles in the dashboard ([#200](https://github.com/ethanelliott/tessellation/pull/200))
- **mail:** add @tessellation/mail to send email ([#159](https://github.com/ethanelliott/tessellation/pull/159))
- **mcp:** add @tessellation/mcp to offer routes as tools ([#175](https://github.com/ethanelliott/tessellation/pull/175))
- **oracle:** add @tessellation/oracle, for Oracle Database ([#207](https://github.com/ethanelliott/tessellation/pull/207))
- **oracle:** job queues, durable steps and locks ([#208](https://github.com/ethanelliott/tessellation/pull/208))
- **orm:** typed tables, queries, relations, indexes and up/down migrations ([#35](https://github.com/ethanelliott/tessellation/pull/35))
- ⚠️  **orm:** keep the ORM's public index to what applications use ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- **orm:** add testTransaction() to postgres and sqlite, and factory() for test and seed rows ([#123](https://github.com/ethanelliott/tessellation/pull/123))
- ⚠️  **orm:** add select, keyset page(), aggregate(), increment() and sql conditions ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **orm:** upsert many, ignore conflicts, nest relations and lock rows ([#137](https://github.com/ethanelliott/tessellation/pull/137))
- **orm:** filter by related rows and relate tables many to many ([#148](https://github.com/ethanelliott/tessellation/pull/148))
- **orm:** add decimal and array columns, and check constraints ([#149](https://github.com/ethanelliott/tessellation/pull/149))
- **orm:** run functions after commit and stream large results ([#150](https://github.com/ethanelliott/tessellation/pull/150))
- **orm:** add soft delete and version checks ([#161](https://github.com/ethanelliott/tessellation/pull/161))
- **orm:** search text columns ([#164](https://github.com/ethanelliott/tessellation/pull/164))
- **orm:** find the nearest vectors ([#165](https://github.com/ethanelliott/tessellation/pull/165))
- **orm:** filter by values within json columns ([#193](https://github.com/ethanelliott/tessellation/pull/193))
- **orm:** views and materialized views ([#194](https://github.com/ethanelliott/tessellation/pull/194))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **orm:** tell which constraint a write broke ([#202](https://github.com/ethanelliott/tessellation/pull/202))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **postgres:** carry topics between instances without Redis ([#156](https://github.com/ethanelliott/tessellation/pull/156))
- **postgres:** add job queues in PostgreSQL ([#157](https://github.com/ethanelliott/tessellation/pull/157))
- **postgres:** run jobs after other jobs, with their results ([#158](https://github.com/ethanelliott/tessellation/pull/158))
- **postgres:** read from replicas ([#162](https://github.com/ethanelliott/tessellation/pull/162))
- **sqlite:** add @tessellation/sqlite ([#31](https://github.com/ethanelliott/tessellation/pull/31))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **storage:** add @tessellation/storage to keep files in S3 or on disk ([#160](https://github.com/ethanelliott/tessellation/pull/160))

### 🩹 Fixes

- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- ⚠️  **bullmq:** give each application its own queue of scheduled jobs ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- **core:** hint at placeholder conversion only when it fixes the value ([#96](https://github.com/ethanelliott/tessellation/pull/96))
- ⚠️  **core:** keep metrics, cron, logs and caches correct under failure ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **http:** documentErrors() and auth markers no longer mutate middleware ([#52](https://github.com/ethanelliott/tessellation/pull/52))
- ⚠️  **http:** HttpRequest keeps its id, proxy trust and response state private ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **http:** give a badly encoded query string the invalid_query_encoding code ([#107](https://github.com/ethanelliott/tessellation/pull/107))
- **http:** refuse to inject HttpRequest outside a request ([#108](https://github.com/ethanelliott/tessellation/pull/108))
- **http:** refuse proxy paths that would leave the target ([#110](https://github.com/ethanelliott/tessellation/pull/110))
- ⚠️  **http:** refuse WebSocket upgrades from other origins ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- ⚠️  **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth() ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- **http:** do not follow symlinks out of a staticFiles() root ([#115](https://github.com/ethanelliott/tessellation/pull/115))
- ⚠️  **http:** refuse CORS for any origin with credentials unless allowed explicitly ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **http:** survive clients that disconnect while sending a body ([#132](https://github.com/ethanelliott/tessellation/pull/132))
- ⚠️  **http:** project every response schema and close streams properly ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **http:** send only declared properties when a schema has dates ([#166](https://github.com/ethanelliott/tessellation/pull/166))
- **http:** shed load while the event loop is blocked for long ([#174](https://github.com/ethanelliott/tessellation/pull/174))
- **http:** keep the request's context in streams ([#177](https://github.com/ethanelliott/tessellation/pull/177))
- **orm:** refuse updates and deletes whose nested conditions name no rows ([#109](https://github.com/ethanelliott/tessellation/pull/109))
- **orm:** keep ids on upsert, page and insert without losing rows ([#133](https://github.com/ethanelliott/tessellation/pull/133))
- **postgres:** convert arrays to jsonb with to_jsonb; drop defaults before retyping ([#89](https://github.com/ethanelliott/tessellation/pull/89))
- **sqlite:** read integers beyond 2^53 ([#203](https://github.com/ethanelliott/tessellation/pull/203))

### 🔥 Performance

- **core:** batch JSON log writes, skip the replacer for plain fields, redact bindings once ([#128](https://github.com/ethanelliott/tessellation/pull/128))
- **http:** a faster request path ([#24](https://github.com/ethanelliott/tessellation/pull/24))
- **http:** answer synchronous handlers without timers or promises ([#143](https://github.com/ethanelliott/tessellation/pull/143))
- **http:** keep small static files in memory and encode live updates once ([#144](https://github.com/ethanelliott/tessellation/pull/144))
- **postgres:** reuse query plans and load relations at the same time ([#145](https://github.com/ethanelliott/tessellation/pull/145))
- **sqlite:** plan a query once, not each time it runs ([#205](https://github.com/ethanelliott/tessellation/pull/205))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **bullmq:** give each application its own queue of scheduled jobs  ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- **http:** agree on WebSocket subprotocols and compare idempotent bodies  ([#139](https://github.com/ethanelliott/tessellation/pull/139))
- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **core:** keep metrics, cron, logs and caches correct under failure  ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **http:** project every response schema and close streams properly  ([#134](https://github.com/ethanelliott/tessellation/pull/134))
- **orm:** add select, keyset page(), aggregate(), increment() and sql conditions  ([#122](https://github.com/ethanelliott/tessellation/pull/122))
- **http:** turn API docs off and time out handlers after 30s by default  ([#116](https://github.com/ethanelliott/tessellation/pull/116))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **http:** refuse CORS for any origin with credentials unless allowed explicitly  ([#112](https://github.com/ethanelliott/tessellation/pull/112))
- **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger  ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **http:** require exp, match key algorithms and curves, and refuse weak keys in jwtAuth()  ([#113](https://github.com/ethanelliott/tessellation/pull/113))
- **http:** refuse WebSocket upgrades from other origins  ([#111](https://github.com/ethanelliott/tessellation/pull/111))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **http:** test requests take query and json; check response JSON with a schema  ([#93](https://github.com/ethanelliott/tessellation/pull/93))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **bullmq:** provideWorker takes one object; stop re-exporting Job  ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- **http:** named rate limits, configurable from code and config  ([#69](https://github.com/ethanelliott/tessellation/pull/69))
- **http:** request.queryString; body limit set per request  ([#68](https://github.com/ethanelliott/tessellation/pull/68))
- **http:** immutable Reply; drop ok() and accepted(); redirect needs a status  ([#67](https://github.com/ethanelliott/tessellation/pull/67))
- **http:** place trees by listing them; parentParams replaces withParams  ([#66](https://github.com/ethanelliott/tessellation/pull/66))
- **http:** a handler can only return the statuses its route declares  ([#63](https://github.com/ethanelliott/tessellation/pull/63))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one service name, one otel section, and the OTEL_* variables  ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **http:** principal() is the one way to read the current principal  ([#57](https://github.com/ethanelliott/tessellation/pull/57))
- **http:** provideHttpMiddleware() is the one way to add global middleware  ([#56](https://github.com/ethanelliott/tessellation/pull/56))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **http:** HttpRequest keeps its id, proxy trust and response state private  ([#54](https://github.com/ethanelliott/tessellation/pull/54))
- **db:** one() expects at most one row; first() takes the first  ([#53](https://github.com/ethanelliott/tessellation/pull/53))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- a testing kit: createTestApplication, testClient and app.get  ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- **orm:** keep the ORM's public index to what applications use  ([#47](https://github.com/ethanelliott/tessellation/pull/47))
- **http:** WebSockets subscribe to core topics  ([#46](https://github.com/ethanelliott/tessellation/pull/46))
- **http:** shrink the error API to HttpError, six factories and mappers  ([#45](https://github.com/ethanelliott/tessellation/pull/45))
- defineDatabase() for several databases per app  ([#44](https://github.com/ethanelliott/tessellation/pull/44))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 2.4.0 (2026-12-05)

### 🚀 Features

- run jobs on one replica only ([#16](https://github.com/ethanelliott/tessellation/pull/16))
- **http:** cookies, with safe defaults and several Set-Cookie headers ([#14](https://github.com/ethanelliott/tessellation/pull/14))
- **postgres:** transaction retries and safer migrations ([#15](https://github.com/ethanelliott/tessellation/pull/15))

## 2.3.0 (2026-12-05)

### 🚀 Features

- production hardening for crashes, logs, keep-alive and health probes ([#13](https://github.com/ethanelliott/tessellation/pull/13))

## 2.2.0 (2026-12-05)

### 🚀 Features

- **http:** one error model for every response, with error chains ([#12](https://github.com/ethanelliott/tessellation/pull/12))

## 2.1.1 (2026-12-05)

### 🩹 Fixes

- harden the request pipeline, jobs, DI, auth and transactions ([#11](https://github.com/ethanelliott/tessellation/pull/11))

## 2.1.0 (2026-11-29)

### 🚀 Features

- **http:** make the JWKS cooldown and cache age jwtAuth() options ([#5](https://github.com/ethanelliott/tessellation/pull/5))

# 2.0.0 (2026-11-29)

A rewrite from scratch around functional providers and `inject()`-based
dependency injection: no decorators and no `reflect-metadata`. It shares no
code with the 0.0.x releases of `@tessellation/core`. Requires Node.js 26.

### 🚀 Features

- **core:** dependency injection with `inject()`, `provide()` and
  root-provided classes; application lifecycle with graceful shutdown
- **core:** configuration with schemas, profiles and placeholders
- **core:** structured logging with a log context, health probes, Prometheus
  metrics, tracing with W3C trace context and OTLP export, `AsyncContext` and
  scheduled jobs
- **http:** new package `@tessellation/http`: typed nested routes with
  validation, on uWebSockets.js or `node:http`
- **http:** OpenAPI 3.1 and Swagger UI, CORS, request ids, cancellation,
  compression, security headers, rate limiting, ETags and in-process requests
- **http:** authentication (JWT and API keys), authorization, request metrics
  and WebSockets
- **postgres:** new package `@tessellation/postgres`: a pooled client with
  injection-safe SQL templates, ambient transactions, migrations, readiness,
  metrics and tracing
