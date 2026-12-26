---
layout: page
sidebar: false
title: Tessellation
titleTemplate: A TypeScript framework for Node.js
---

<MeshBackground />

<div class="home">

<section class="home-hero">
<div class="home-pitch">
<h1>The parts of a Node.js app, already fitted together</h1>
<p>Tessellation is a TypeScript framework with typed routes, a database, sign-in, background jobs and monitoring. Add the pieces you need. They share one configuration, one test setup and one clean shutdown.</p>
<div class="home-actions">
<a class="home-button" href="./getting-started">Get started</a>
<a class="home-button quiet" href="./introduction">What is Tessellation?</a>
</div>
</div>
<div class="home-code vp-doc">

::: code-group

<<< ../samples/notes.ts [notes.ts]

<<< ../samples/main.ts [main.ts]

<<< ../samples/client.ts [client.ts]

:::

</div>
</section>

<section class="home-section">
<h2>Define it once</h2>
<div class="home-columns">
<div>
<h3>A table</h3>
<p>gives you typed rows and queries, and <a href="./orm/migrations">its migrations are generated</a>.</p>
</div>
<div>
<h3>A route</h3>
<p>validates its requests, types its handler, and becomes <a href="./http/openapi">OpenAPI</a> and a <a href="./http/client">typed client</a>.</p>
</div>
<div>
<h3>A job</h3>
<p>is saved in the same transaction as your data, so <a href="./core/job-queues">neither happens without the other</a>.</p>
</div>
</div>
</section>

<section class="home-section">
<h2>What is in the box</h2>
<dl class="home-list">
<dt>HTTP</dt>
<dd><a href="./http/routes">Routes</a> <a href="./http/websockets">WebSockets</a> <a href="./http/streaming">Server-sent events</a> <a href="./http/uploads">Uploads</a> <a href="./http/caching">Caching</a> <a href="./http/versions">API versions</a> <a href="./http/webhooks">Webhooks</a> <a href="./http/vite">Vite web apps</a></dd>
<dt>Sign-in</dt>
<dd><a href="./accounts">User accounts</a> <a href="./accounts#api-keys">API keys</a> <a href="./http/authentication#passkeys">Passkeys</a> <a href="./http/authentication">Google, GitHub and others</a> <a href="./http/authentication#sessions-and-passwords">Sessions</a> <a href="./http/authentication#policies">Policies</a> <a href="./http/rate-limiting">Rate limits</a></dd>
<dt>Data</dt>
<dd><a href="./postgres">PostgreSQL</a> <a href="./sqlite">SQLite</a> <a href="./oracle">Oracle Database</a> <a href="./redis">Redis</a> <a href="./orm/relations">Relations</a> <a href="./core/tenants">Tenants</a> <a href="./storage">File storage</a> <a href="./admin">Admin site</a></dd>
<dt>Background work</dt>
<dd><a href="./core/job-queues">Job queues</a> <a href="./core/job-queues#jobs-that-take-days">Long-running steps</a> <a href="./core/scheduled-jobs">Schedules</a> <a href="./core/topics">Topics</a> <a href="./core/locks">Locks</a> <a href="./core/threads">Threads</a> <a href="./mail">Mail</a></dd>
<dt>Operations</dt>
<dd><a href="./core/logging">Logs</a> <a href="./core/metrics">Metrics</a> <a href="./core/tracing">Traces</a> <a href="./core/health">Health probes</a> <a href="./core/profiling">Profiling</a> <a href="./core/feature-flags">Feature flags</a> <a href="./http/dashboard">Development dashboard</a></dd>
</dl>
</section>

<section class="home-section home-start vp-doc">
<h2>Start a project</h2>

Tessellation needs Node.js 26 or later. This creates a small API with a database and tests:

```sh
pnpm dlx @tessellation/cli new notes
```

[Getting started](./getting-started.md) takes it from there.

</section>

</div>
