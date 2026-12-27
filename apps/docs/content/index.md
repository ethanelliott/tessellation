---
layout: page
sidebar: false
title: Tessellation
titleTemplate: A TypeScript framework for Node.js
---

<div class="home">

<section class="home-hero">
<HeroMesh />
<div class="home-width">
<h1>Your whole <br>Node.js backend, <br>in one piece</h1>
<p>Tessellation is a TypeScript framework that gives you typed routes, a database, sign-in, background jobs and monitoring. Start with the pieces you need and add more as you grow. They share one configuration, one test setup and one clean shutdown.</p>
<div class="home-actions">
<a class="home-button" href="./getting-started">Get started</a>
<a class="home-link" href="./introduction">What is Tessellation?</a>
</div>
</div>
</section>

<section class="home-once">
<div class="home-width">
<div class="home-files">
<div>
<h2>Write it once</h2>
<figure class="vp-doc">
<figcaption>notes.ts</figcaption>

<<< ../samples/notes.ts{ts trace=notes,noteRoutes}

</figure>
</div>
<div>
<figure class="vp-doc">
<figcaption>main.ts</figcaption>

<<< ../samples/main.ts{ts trace=notes,noteRoutes}

</figure>
<figure class="vp-doc">
<figcaption>client.ts</figcaption>

<<< ../samples/client.ts{ts trace=notes,noteRoutes}

</figure>
</div>
</div>
<div class="home-claims">
<div>
<h3><span class="trace-1">Your table</span></h3>
<p>types your rows and queries. When you change it, <a href="./orm/migrations">the migration is generated for you</a>.</p>
</div>
<div>
<h3><span class="trace-2">Your route</span></h3>
<p>checks every request and types its handler. You get <a href="./http/openapi">OpenAPI docs</a> and a <a href="./http/client">typed client</a> from it too.</p>
</div>
<div>
<h3>Your job</h3>
<p>is saved in the same transaction as your data, so <a href="./core/job-queues">you never get one without the other</a>.</p>
</div>
</div>
</div>
</section>

<section class="home-box">
<div class="home-width">
<h2>Pick your pieces</h2>
</div>
</section>

<FacetEdge class="into-navy" :index="0" />
<section class="home-band on-navy">
<div class="home-width">
<div>
<h3>HTTP</h3>
<p>Typed from the request to the reply.</p>
</div>
<ul>
<li><a href="./http/routes">Routes</a></li>
<li><a href="./http/websockets">WebSockets</a></li>
<li><a href="./http/streaming">Server-sent events</a></li>
<li><a href="./http/uploads">Uploads</a></li>
<li><a href="./http/caching">Caching</a></li>
<li><a href="./http/versions">API versions</a></li>
<li><a href="./http/webhooks">Webhooks</a></li>
<li><a href="./http/vite">Vite web apps</a></li>
</ul>
</div>
</section>

<FacetEdge class="into-blue" :index="1" />
<section class="home-band on-blue">
<div class="home-width">
<div>
<h3>Sign-in</h3>
<p>Your users stay in your own table.</p>
</div>
<ul>
<li><a href="./accounts">User accounts</a></li>
<li><a href="./accounts#api-keys">API keys</a></li>
<li><a href="./http/authentication#passkeys">Passkeys</a></li>
<li><a href="./http/authentication">Google, GitHub and others</a></li>
<li><a href="./http/authentication#sessions-and-passwords">Sessions</a></li>
<li><a href="./http/authentication#policies">Policies</a></li>
<li><a href="./http/rate-limiting">Rate limits</a></li>
</ul>
</div>
</section>

<FacetEdge class="into-azure" :index="2" />
<section class="home-band on-azure">
<div class="home-width">
<div>
<h3>Data</h3>
<p>One way to define your tables, whichever database you run.</p>
</div>
<ul>
<li><a href="./postgres">PostgreSQL</a></li>
<li><a href="./sqlite">SQLite</a></li>
<li><a href="./oracle">Oracle Database</a></li>
<li><a href="./redis">Redis</a></li>
<li><a href="./orm/relations">Relations</a></li>
<li><a href="./core/tenants">Tenants</a></li>
<li><a href="./storage">File storage</a></li>
<li><a href="./admin">Admin site</a></li>
</ul>
</div>
</section>

<FacetEdge class="into-sky" :index="3" />
<section class="home-band on-sky">
<div class="home-width">
<div>
<h3>Background work</h3>
<p>Your queues run in your database, so there is nothing else to host.</p>
</div>
<ul>
<li><a href="./core/job-queues">Job queues</a></li>
<li><a href="./core/job-queues#jobs-that-take-days">Long-running steps</a></li>
<li><a href="./core/scheduled-jobs">Schedules</a></li>
<li><a href="./core/topics">Topics</a></li>
<li><a href="./core/locks">Locks</a></li>
<li><a href="./core/threads">Threads</a></li>
<li><a href="./mail">Mail</a></li>
</ul>
</div>
</section>

<FacetEdge class="into-ice" :index="4" />
<section class="home-band on-ice">
<div class="home-width">
<div>
<h3>Operations</h3>
<p>See what your app is doing, and how well.</p>
</div>
<ul>
<li><a href="./core/logging">Logs</a></li>
<li><a href="./core/metrics">Metrics</a></li>
<li><a href="./core/tracing">Traces</a></li>
<li><a href="./core/health">Health probes</a></li>
<li><a href="./core/profiling">Profiling</a></li>
<li><a href="./core/feature-flags">Feature flags</a></li>
<li><a href="./http/dashboard">Development dashboard</a></li>
</ul>
</div>
</section>

<FacetEdge class="into-white" :index="5" />
<section class="home-start on-white">
<div class="home-width">
<div>
<h2>Start with an app that works</h2>
<p>One command gives you a small API with a database and tests. You need Node.js 26 or later.</p>
</div>
<div class="vp-doc">

```sh
pnpm dlx @tessellation/cli new notes
```

<div class="home-actions">
<a class="home-button" href="./getting-started">Build it step by step</a>
<a class="home-link" href="./existing-database">Bring your PostgreSQL database</a>
</div>
</div>
</div>
</section>

</div>
