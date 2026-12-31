## 4.4.1 (2026-12-31)

This was a version bump only for core to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- storage and mail follow interruptible() ([#394](https://github.com/ethanelliott/tessellation/pull/394))
- **oracle:** end queries inside interruptible() ([#393](https://github.com/ethanelliott/tessellation/pull/393))
- **postgres:** end queries inside interruptible() on the server ([#391](https://github.com/ethanelliott/tessellation/pull/391))
- **core:** end work early when a signal aborts, with interruptible() ([#389](https://github.com/ethanelliott/tessellation/pull/389))
- **core:** stop at once on a signal while starting ([#387](https://github.com/ethanelliott/tessellation/pull/387))

## 4.3.0 (2026-12-30)

This was a version bump only for core to align it with other projects, there were no code changes.

## 4.2.1 (2026-12-30)

### 🩹 Fixes

- **core:** exit when something is still open after stopping on a signal ([#374](https://github.com/ethanelliott/tessellation/pull/374))

## 4.2.0 (2026-12-29)

### 🚀 Features

- **core:** remove the series of a metric by their labels ([#369](https://github.com/ethanelliott/tessellation/pull/369))

## 4.1.1 (2026-12-29)

This was a version bump only for core to align it with other projects, there were no code changes.

## 4.1.0 (2026-12-29)

### 🚀 Features

- **core:** let connections come and go under the same name ([#354](https://github.com/ethanelliott/tessellation/pull/354))

### 🩹 Fixes

- **http:** run filters of streams and sockets for their own client ([#356](https://github.com/ethanelliott/tessellation/pull/356))

# 4.0.0 (2026-12-28)

### 🚀 Features

- **core:** find missing providers before a request does ([#345](https://github.com/ethanelliott/tessellation/pull/345))
- **core:** keep connections up with provideConnection() ([#344](https://github.com/ethanelliott/tessellation/pull/344))
- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- **core:** treat an empty placeholder as not set where a setting cannot be empty ([#340](https://github.com/ethanelliott/tessellation/pull/340))
- **core:** let a scheduled job leave its runs out of traces ([#339](https://github.com/ethanelliott/tessellation/pull/339))
- ⚠️  **http:** make uWebSockets.js an optional peer dependency ([#332](https://github.com/ethanelliott/tessellation/pull/332))
- ⚠️  make mistakes loud and common code short ([#331](https://github.com/ethanelliott/tessellation/pull/331))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- **http:** make uWebSockets.js an optional peer dependency  ([#332](https://github.com/ethanelliott/tessellation/pull/332))
- make mistakes loud and common code short  ([#331](https://github.com/ethanelliott/tessellation/pull/331))

## 3.4.0 (2026-12-28)

### 🚀 Features

- **core:** send min and max with OTLP histogram deltas ([#328](https://github.com/ethanelliott/tessellation/pull/328))
- **core:** let an HTTP client wait longer after a 429 ([#322](https://github.com/ethanelliott/tessellation/pull/322))
- **http:** leave clients out of traces by user agent ([#320](https://github.com/ethanelliott/tessellation/pull/320))

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **core:** keep a failing ignore function from failing the logging code ([#307](https://github.com/ethanelliott/tessellation/pull/307))
- **core:** keep the password of an invalid URL out of the error ([#305](https://github.com/ethanelliott/tessellation/pull/305))
- **core:** hide all of a password in a URL ([#303](https://github.com/ethanelliott/tessellation/pull/303))

## 3.2.0 (2026-12-26)

### 🚀 Features

- **core:** list and undo migrations from the application ([#286](https://github.com/ethanelliott/tessellation/pull/286))
- **http:** return the token that authenticated the request ([#284](https://github.com/ethanelliott/tessellation/pull/284))
- **core:** update several metrics from one computation ([#283](https://github.com/ethanelliott/tessellation/pull/283))

### 🩹 Fixes

- **core:** read CSV rows of many cells in linear time ([#295](https://github.com/ethanelliott/tessellation/pull/295))
- **accounts:** take as long to answer whether or not there is an account ([#287](https://github.com/ethanelliott/tessellation/pull/287))

## 3.1.1 (2026-12-26)

### 🩹 Fixes

- **core:** report an error whatever text its message holds ([#271](https://github.com/ethanelliott/tessellation/pull/271))
- **core:** limit how much memory the in-memory cache takes up ([#267](https://github.com/ethanelliott/tessellation/pull/267))
- **core:** redact logged secrets at any depth and in class instances ([#265](https://github.com/ethanelliott/tessellation/pull/265))
- **core:** redact JWTs in logs whatever their field name ([#264](https://github.com/ethanelliott/tessellation/pull/264))
- **core:** look for passwords in logged text in linear time ([#263](https://github.com/ethanelliott/tessellation/pull/263))
- **core:** read a CSV row that arrives in small chunks in linear time ([#262](https://github.com/ethanelliott/tessellation/pull/262))
- **http:** keep the cached responses of tenants apart ([#259](https://github.com/ethanelliott/tessellation/pull/259))
- **core:** keep the headers of an HTTP client from redirects elsewhere ([#258](https://github.com/ethanelliott/tessellation/pull/258))

## 3.1.0 (2026-12-26)

### 🚀 Features

- **core:** time garbage collections in the process metrics ([#250](https://github.com/ethanelliott/tessellation/pull/250))
- leave requests and background work out of traces ([#238](https://github.com/ethanelliott/tessellation/pull/238))
- **core:** let settings be required ([#237](https://github.com/ethanelliott/tessellation/pull/237))
- **cli:** look for mistakes before production with doctor ([#235](https://github.com/ethanelliott/tessellation/pull/235))
- support Bun ([#246](https://github.com/ethanelliott/tessellation/pull/246))
- **core:** add the total CPU time and file descriptors to the process metrics ([#242](https://github.com/ethanelliott/tessellation/pull/242))
- **core:** export metrics as deltas over OTLP, with their unit ([#236](https://github.com/ethanelliott/tessellation/pull/236))

### 🩹 Fixes

- **core:** resolve and validate the options of provideHttpClient() ([#234](https://github.com/ethanelliott/tessellation/pull/234))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **oracle:** job queues, durable steps and locks ([#208](https://github.com/ethanelliott/tessellation/pull/208))
- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- **http:** record profiles in the dashboard ([#200](https://github.com/ethanelliott/tessellation/pull/200))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **http:** deliver webhooks and fetch URLs from users safely ([#187](https://github.com/ethanelliott/tessellation/pull/187))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** run work on other threads ([#184](https://github.com/ethanelliott/tessellation/pull/184))
- **core:** error reporting ([#199](https://github.com/ethanelliott/tessellation/pull/199))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **core:** presence across instances ([#195](https://github.com/ethanelliott/tessellation/pull/195))
- **core:** add retry(), concurrently() and Loader ([#183](https://github.com/ethanelliott/tessellation/pull/183))
- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **core:** add encryption, tokens for links and signed URLs ([#181](https://github.com/ethanelliott/tessellation/pull/181))
- add feature flags ([#180](https://github.com/ethanelliott/tessellation/pull/180))
- **core:** apply config changes without a restart ([#179](https://github.com/ethanelliott/tessellation/pull/179))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- add translations ([#178](https://github.com/ethanelliott/tessellation/pull/178))
- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- **core:** limit concurrent requests of HTTP clients ([#169](https://github.com/ethanelliott/tessellation/pull/169))
- **postgres:** carry topics between instances without Redis ([#156](https://github.com/ethanelliott/tessellation/pull/156))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **core:** run an application in several processes ([#147](https://github.com/ethanelliott/tessellation/pull/147))
- **core:** tag cache entries and serve stale values while refreshing ([#140](https://github.com/ethanelliott/tessellation/pull/140))
- **core:** add Cache with single-flight getOrSet, and a Redis backend in @tessellation/redis ([#119](https://github.com/ethanelliott/tessellation/pull/119))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- ⚠️  **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **core:** test applications serve health probes on a free local port ([#97](https://github.com/ethanelliott/tessellation/pull/97))
- **core:** test applications serve HTTP in memory by default ([#92](https://github.com/ethanelliott/tessellation/pull/92))
- **core:** topics.backend picks local or redis, chosen by config ([#90](https://github.com/ethanelliott/tessellation/pull/90))
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** one service name, one otel section, and the OTEL_* variables ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- ⚠️  **core:** one registration rule for define*: configured things are provided ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  a testing kit: createTestApplication, testClient and app.get ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **core:** keep the injection context across awaits ([#38](https://github.com/ethanelliott/tessellation/pull/38))
- **core:** circuit breaker for HttpClient ([#37](https://github.com/ethanelliott/tessellation/pull/37))
- **core:** in-process topics, for live state over SSE and WebSockets ([#29](https://github.com/ethanelliott/tessellation/pull/29))
- **core:** export logs and metrics over OTLP ([#30](https://github.com/ethanelliott/tessellation/pull/30))
- **core:** HTTP clients with timeouts, retries, tracing and metrics ([#28](https://github.com/ethanelliott/tessellation/pull/28))

### 🩹 Fixes

- ⚠️  **core:** keep metrics, cron, logs and caches correct under failure ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **core:** hint at placeholder conversion only when it fixes the value ([#96](https://github.com/ethanelliott/tessellation/pull/96))

### 🔥 Performance

- **http:** keep small static files in memory and encode live updates once ([#144](https://github.com/ethanelliott/tessellation/pull/144))
- **core:** batch JSON log writes, skip the replacer for plain fields, redact bindings once ([#128](https://github.com/ethanelliott/tessellation/pull/128))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **core:** keep metrics, cron, logs and caches correct under failure  ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger  ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one service name, one otel section, and the OTEL_* variables  ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- a testing kit: createTestApplication, testClient and app.get  ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for core to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for core to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for core to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **oracle:** job queues, durable steps and locks ([#208](https://github.com/ethanelliott/tessellation/pull/208))
- **core:** durable steps, sleeps and events in jobs ([#191](https://github.com/ethanelliott/tessellation/pull/191))
- **http:** record profiles in the dashboard ([#200](https://github.com/ethanelliott/tessellation/pull/200))
- ⚠️  **sqlite:** job queues, with the queue API in core ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **orm:** keep tables to the rows of the current tenant ([#189](https://github.com/ethanelliott/tessellation/pull/189))
- **http:** deliver webhooks and fetch URLs from users safely ([#187](https://github.com/ethanelliott/tessellation/pull/187))
- **orm:** add mapped() and encrypted() columns ([#185](https://github.com/ethanelliott/tessellation/pull/185))
- **core:** run work on other threads ([#184](https://github.com/ethanelliott/tessellation/pull/184))
- **core:** error reporting ([#199](https://github.com/ethanelliott/tessellation/pull/199))
- **core:** read and write CSV ([#197](https://github.com/ethanelliott/tessellation/pull/197))
- **core:** presence across instances ([#195](https://github.com/ethanelliott/tessellation/pull/195))
- **core:** add retry(), concurrently() and Loader ([#183](https://github.com/ethanelliott/tessellation/pull/183))
- **core:** add locks and tasks that run on one instance ([#182](https://github.com/ethanelliott/tessellation/pull/182))
- **core:** add encryption, tokens for links and signed URLs ([#181](https://github.com/ethanelliott/tessellation/pull/181))
- add feature flags ([#180](https://github.com/ethanelliott/tessellation/pull/180))
- **core:** apply config changes without a restart ([#179](https://github.com/ethanelliott/tessellation/pull/179))
- **http:** add a development dashboard ([#176](https://github.com/ethanelliott/tessellation/pull/176))
- add translations ([#178](https://github.com/ethanelliott/tessellation/pull/178))
- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- **core:** limit concurrent requests of HTTP clients ([#169](https://github.com/ethanelliott/tessellation/pull/169))
- **postgres:** carry topics between instances without Redis ([#156](https://github.com/ethanelliott/tessellation/pull/156))
- **core:** record who did what with an audit log ([#155](https://github.com/ethanelliott/tessellation/pull/155))
- **core:** run an application in several processes ([#147](https://github.com/ethanelliott/tessellation/pull/147))
- **core:** tag cache entries and serve stale values while refreshing ([#140](https://github.com/ethanelliott/tessellation/pull/140))
- **core:** add Cache with single-flight getOrSet, and a Redis backend in @tessellation/redis ([#119](https://github.com/ethanelliott/tessellation/pull/119))
- ⚠️  **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- ⚠️  **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **core:** test applications serve health probes on a free local port ([#97](https://github.com/ethanelliott/tessellation/pull/97))
- **core:** test applications serve HTTP in memory by default ([#92](https://github.com/ethanelliott/tessellation/pull/92))
- **core:** topics.backend picks local or redis, chosen by config ([#90](https://github.com/ethanelliott/tessellation/pull/90))
- ⚠️  **db:** migration commands read the app's config; migrate() needs no directory ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- ⚠️  **http:** provideRoutes() lets any module add routes ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- ⚠️  **core:** one service name, one otel section, and the OTEL_* variables ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- ⚠️  **core:** one registration rule for define*: configured things are provided ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  a testing kit: createTestApplication, testClient and app.get ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  every time and size option accepts Duration and Size ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **core:** keep the injection context across awaits ([#38](https://github.com/ethanelliott/tessellation/pull/38))
- **core:** circuit breaker for HttpClient ([#37](https://github.com/ethanelliott/tessellation/pull/37))
- **core:** in-process topics, for live state over SSE and WebSockets ([#29](https://github.com/ethanelliott/tessellation/pull/29))
- **core:** export logs and metrics over OTLP ([#30](https://github.com/ethanelliott/tessellation/pull/30))
- **core:** HTTP clients with timeouts, retries, tracing and metrics ([#28](https://github.com/ethanelliott/tessellation/pull/28))

### 🩹 Fixes

- ⚠️  **core:** keep metrics, cron, logs and caches correct under failure ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **core:** hint at placeholder conversion only when it fixes the value ([#96](https://github.com/ethanelliott/tessellation/pull/96))

### 🔥 Performance

- **http:** keep small static files in memory and encode live updates once ([#144](https://github.com/ethanelliott/tessellation/pull/144))
- **core:** batch JSON log writes, skip the replacer for plain fields, redact bindings once ([#128](https://github.com/ethanelliott/tessellation/pull/128))

### ⚠️  Breaking Changes

- **sqlite:** job queues, with the queue API in core  ([#190](https://github.com/ethanelliott/tessellation/pull/190))
- **core:** keep metrics, cron, logs and caches correct under failure  ([#135](https://github.com/ethanelliott/tessellation/pull/135))
- **http:** count rate limits by principal; add @tessellation/redis with a shared rate-limit store  ([#114](https://github.com/ethanelliott/tessellation/pull/114))
- **core:** write JSON logs in pino's format, and add pinoSink() to log through a pino logger  ([#131](https://github.com/ethanelliott/tessellation/pull/131))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **db:** migration commands read the app's config; migrate() needs no directory  ([#74](https://github.com/ethanelliott/tessellation/pull/74))
- **http:** provideRoutes() lets any module add routes  ([#62](https://github.com/ethanelliott/tessellation/pull/62))
- **core:** one service name, one otel section, and the OTEL_* variables  ([#61](https://github.com/ethanelliott/tessellation/pull/61))
- **core:** one registration rule for define*: configured things are provided  ([#60](https://github.com/ethanelliott/tessellation/pull/60))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- a testing kit: createTestApplication, testClient and app.get  ([#48](https://github.com/ethanelliott/tessellation/pull/48))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- every time and size option accepts Duration and Size  ([#41](https://github.com/ethanelliott/tessellation/pull/41))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## Before 3.0.0

The packages share one version. Releases before 3.0.0 are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
