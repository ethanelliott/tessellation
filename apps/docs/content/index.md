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

<section class="home-section">
<div class="home-width">
<h2>Write it once</h2>

<div class="home-prism of-four">
<div class="home-source vp-doc">
<h3>Your route</h3>
<p>Say what comes in and what goes out.</p>

<<< ../samples/notes.ts{ts pick=r.post(}

</div>
<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50 100 0 100 25z" /><path d="M0 50 100 25 100 50z" /><path d="M0 50 100 50 100 75z" /><path d="M0 50 100 75 100 100z" /></svg>
<ul>
<li><a href="./http/routes">Every request is checked</a><span>Bad input never reaches your code.</span></li>
<li><a href="./http/routes">Your handler is typed</a><span>The body already has the right type.</span></li>
<li><a href="./http/openapi">Your API has docs</a><span>They come from the route, so they stay up to date.</span></li>
<li><a href="./http/client">Your front end has a client</a><span>It knows every route and what it returns.</span></li>
</ul>
</div>

<div class="home-prism of-three">
<div class="home-source vp-doc">
<h3>Your table</h3>
<p>Name the columns you want to keep.</p>

<<< ../samples/notes.ts{ts pick=table(}

</div>
<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 50 100 0 100 33.3333z" /><path d="M0 50 100 33.3333 100 66.6667z" /><path d="M0 50 100 66.6667 100 100z" /></svg>
<ul>
<li><a href="./orm/tables">Your rows are typed</a><span>Each column has its own type.</span></li>
<li><a href="./orm/queries">Your queries are checked</a><span>Rename a column and you see what breaks.</span></li>
<li><a href="./orm/migrations">Your migrations are generated</a><span>Change the table and get the migration.</span></li>
</ul>
</div>

<div class="home-prism of-job">
<div class="home-source">
<h3>Your job</h3>
<p>Add it in the same transaction as your data. You get both or neither, <a href="./core/job-queues">never one without the other</a>.</p>
</div>
<div class="home-outcomes">
<figure>
<svg viewBox="0 0 320 180" aria-hidden="true"><path class="is-data" d="M0 0 320 0 0 180z" /><path class="is-job" d="M320 0 320 180 0 180z" /><text x="24" y="46">The order</text><text class="is-job-name" x="296" y="150">The receipt</text></svg>
<figcaption>It commits: both are saved.</figcaption>
</figure>
<figure>
<svg viewBox="0 0 320 180" aria-hidden="true"><path class="is-gone" d="M2 2 304 2 2 172z" /><path class="is-gone" d="M318 12 318 178 24 178z" /><text x="24" y="46">No order</text><text class="is-job-name" x="296" y="150">No receipt</text></svg>
<figcaption>It fails: neither is.</figcaption>
</figure>
</div>
</div>
</div>
</section>

<section class="home-section">
<div class="home-width">
<h2>One app and one database</h2>
<p class="home-lead">That is all you have to run. When you want several copies of your app, <a href="./redis">add Redis</a> to share caches, sessions and rate limits between them.</p>
<div class="home-map">
<div class="is-clients">
<h3>Your users</h3>
<ul>
<li>Browsers</li>
<li>Mobile apps</li>
<li>Other services</li>
</ul>
</div>
<svg viewBox="0 0 40 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0 40 50 0 100z" /></svg>
<div class="is-app">
<h3>Your app</h3>
<ul>
<li>Routes</li>
<li>Sign-in</li>
<li>Admin site</li>
<li>Job workers</li>
<li>Schedules</li>
<li>Metrics</li>
</ul>
</div>
<svg viewBox="0 0 40 100" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0 40 50 0 100z" /></svg>
<div class="is-database">
<h3>Your database</h3>
<ul>
<li>Your tables</li>
<li>User accounts</li>
<li>API keys</li>
<li>Job queues</li>
</ul>
</div>
</div>
</div>
</section>

<section class="home-section home-speed">
<div class="home-width">
<div>
<h2>Keeps up with Fastify</h2>
<p class="home-lead">And it adds a request ID and security headers to every reply while it does. The others here don’t.</p>
</div>
<figure>
<figcaption>Requests per second</figcaption>
<dl>
<dt>Node.js, no framework</dt>
<dd><i style="width: 100.0%"></i><b>68,500</b></dd>
<dt class="is-ours">Tessellation</dt>
<dd class="is-ours"><i style="width: 91.5%"></i><b>62,700</b></dd>
<dt>Fastify</dt>
<dd><i style="width: 90.1%"></i><b>61,700</b></dd>
<dt>Hono</dt>
<dd><i style="width: 84.2%"></i><b>57,700</b></dd>
</dl>
<p>One small JSON reply, 100 connections, Node.js 26, and an average of three runs on a 2.1 GHz cloud server. Tessellation runs on uWebSockets.js, its default. <a href="https://github.com/ethanelliott/tessellation/blob/main/benchmarks/http/README.md">See every result and run it yourself</a>.</p>
</figure>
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
<p>Your jobs survive a restart and retry when they fail.</p>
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
