## 4.4.1 (2026-12-31)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 4.4.0 (2026-12-31)

### 🚀 Features

- **core:** stop at once on a signal while starting ([#387](https://github.com/ethanelliott/tessellation/pull/387))

## 4.3.0 (2026-12-30)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 4.2.1 (2026-12-30)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 4.2.0 (2026-12-29)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 4.1.1 (2026-12-29)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 4.1.0 (2026-12-29)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

# 4.0.0 (2026-12-28)

### 🚀 Features

- **core:** find missing providers before a request does ([#345](https://github.com/ethanelliott/tessellation/pull/345))
- ⚠️  refuse what JSON can't hold, and type what it changes ([#343](https://github.com/ethanelliott/tessellation/pull/343))
- **core:** support nx migrate ([#333](https://github.com/ethanelliott/tessellation/pull/333))

### ⚠️  Breaking Changes

- refuse what JSON can't hold, and type what it changes  ([#343](https://github.com/ethanelliott/tessellation/pull/343))

## 3.4.0 (2026-12-28)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.3.0 (2026-12-27)

### 🩹 Fixes

- **core:** keep the password of an invalid URL out of the error ([#305](https://github.com/ethanelliott/tessellation/pull/305))

## 3.2.0 (2026-12-26)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.1.1 (2026-12-26)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.1.0 (2026-12-26)

### 🚀 Features

- **core:** export metrics as deltas over OTLP, with their unit ([#236](https://github.com/ethanelliott/tessellation/pull/236))

# 3.0.0 (2026-12-26)

### 🚀 Features

- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **core:** topics.backend picks local or redis, chosen by config ([#90](https://github.com/ethanelliott/tessellation/pull/90))
- ⚠️  **bullmq:** provideWorker takes one object; stop re-exporting Job ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **bullmq:** add @tessellation/bullmq for background jobs ([#10](https://github.com/ethanelliott/tessellation/pull/10))

### 🩹 Fixes

- ⚠️  **bullmq:** give each application its own queue of scheduled jobs ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))

### ⚠️  Breaking Changes

- **bullmq:** give each application its own queue of scheduled jobs  ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **bullmq:** provideWorker takes one object; stop re-exporting Job  ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## 3.0.0-rc.3 (2026-12-26)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.0.0-rc.2 (2026-12-26)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.0.0-rc.1 (2026-12-25)

This was a version bump only for bullmq to align it with other projects, there were no code changes.

## 3.0.0-rc.0 (2026-12-25)

### 🚀 Features

- **core:** run commands with the application ([#172](https://github.com/ethanelliott/tessellation/pull/172))
- ⚠️  **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** name the provide function when a framework config section is missing ([#102](https://github.com/ethanelliott/tessellation/pull/102))
- ⚠️  **core:** create classes in root without providedIn; refuse abstract ones ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **core:** topics.backend picks local or redis, chosen by config ([#90](https://github.com/ethanelliott/tessellation/pull/90))
- ⚠️  **bullmq:** provideWorker takes one object; stop re-exporting Job ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- ⚠️  **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- ⚠️  **core:** start hooks return their stop hook; onShutdown is gone ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- ⚠️  **core:** classes are created in root only with providedIn = 'root' ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- ⚠️  one jobs API; jobs.backend picks local timers or BullMQ ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- ⚠️  defineConfig takes settings directly; missing sections validate as {} ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- ⚠️  defaults live in config schemas; code settings are the lowest config layer ([#39](https://github.com/ethanelliott/tessellation/pull/39))
- **bullmq:** add @tessellation/bullmq for background jobs ([#10](https://github.com/ethanelliott/tessellation/pull/10))

### 🩹 Fixes

- ⚠️  **bullmq:** give each application its own queue of scheduled jobs ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- ⚠️  **bullmq:** abort jobs on shutdown and keep other applications' schedules ([#136](https://github.com/ethanelliott/tessellation/pull/136))

### ⚠️  Breaking Changes

- **bullmq:** give each application its own queue of scheduled jobs  ([#141](https://github.com/ethanelliott/tessellation/pull/141))
- **bullmq:** abort jobs on shutdown and keep other applications' schedules  ([#136](https://github.com/ethanelliott/tessellation/pull/136))
- **core:** add settings.secret() and redact connection strings, JWTs and URL passwords in logs  ([#118](https://github.com/ethanelliott/tessellation/pull/118))
- **core:** create classes in root without providedIn; refuse abstract ones  ([#99](https://github.com/ethanelliott/tessellation/pull/99))
- **bullmq:** provideWorker takes one object; stop re-exporting Job  ([#72](https://github.com/ethanelliott/tessellation/pull/72))
- **core:** inject(MetricsRegistry) and inject(Tracer) are the one way in  ([#58](https://github.com/ethanelliott/tessellation/pull/58))
- **core:** start hooks return their stop hook; onShutdown is gone  ([#55](https://github.com/ethanelliott/tessellation/pull/55))
- **core:** classes are created in root only with providedIn = 'root'  ([#51](https://github.com/ethanelliott/tessellation/pull/51))
- one jobs API; jobs.backend picks local timers or BullMQ  ([#42](https://github.com/ethanelliott/tessellation/pull/42))
- defineConfig takes settings directly; missing sections validate as {}  ([#40](https://github.com/ethanelliott/tessellation/pull/40))
- defaults live in config schemas; code settings are the lowest config layer  ([#39](https://github.com/ethanelliott/tessellation/pull/39))

## Before 3.0.0

The packages share one version. `@tessellation/bullmq` was not released before
3.0.0; releases of the other packages before then are listed in the
[workspace changelog](https://github.com/ethanelliott/tessellation/blob/main/CHANGELOG.md).
