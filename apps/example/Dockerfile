# Build from the repository root:
#   docker build -f apps/example/Dockerfile -t example-projects .

FROM oven/bun:1.4.4 AS bun

FROM node:26-slim AS build
# The version in package.json's packageManager.
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo

# Dependencies first, so source changes reuse this layer.
COPY package.json bun.lock bunfig.toml ./
COPY packages/core/package.json packages/core/
COPY packages/http/package.json packages/http/
COPY packages/postgres/package.json packages/postgres/
COPY packages/bullmq/package.json packages/bullmq/
COPY apps/example/package.json apps/example/
COPY benchmarks/http/package.json benchmarks/http/
# Everything, to build; then the example's production dependencies alone in
# /app, from the same lockfile and bun's cache, so nothing is fetched twice.
RUN bun install --frozen-lockfile \
 && mkdir /app \
 && tar -c package.json bun.lock bunfig.toml \
      packages/*/package.json apps/*/package.json benchmarks/*/package.json \
  | tar -x -C /app \
 && cd /app \
 && bun install --frozen-lockfile --production --filter @tessellation/example \
 && rm -rf bun.lock packages/bullmq benchmarks

COPY . .
# The packages go in as they are published (bun pm pack: their `files`), and
# the example's own files after them.
RUN bun nx run-many --target=build --projects=core,http,postgres \
 && for package in core http postgres; do \
      tarball="$(cd packages/$package && bun pm pack --quiet --destination /tmp)" \
      && tar -xzf "$tarball" -C /app/packages/$package --strip-components=1; \
    done \
 && cp -r apps/example/src apps/example/config apps/example/migrations \
      /app/apps/example/ \
 && find /app/apps/example/src -name '*.spec.ts' -delete

# uWebSockets.js ships binaries for every platform: keep this one only.
RUN cd /app \
 && keep="uws_$(node -p "process.platform + '_' + process.arch + '_' + process.versions.modules").node" \
 && find node_modules -name 'uws_*.node' ! -name "$keep" -delete \
 && find node_modules packages -name '*.map' -delete

FROM node:26-slim
ENV NODE_ENV=production \
    TESSELLATION_PROFILES=prod
# The workspace layout bun installed into: node_modules/ holds the
# dependencies, and the example and packages link to them.
WORKDIR /app/apps/example
COPY --from=build --chown=node:node /app /app
USER node
# 3000: API and WebSockets. 8081: probes and /metrics.
EXPOSE 3000 8081
# Node runs the TypeScript sources directly; the stop signal is SIGTERM.
CMD ["node", "src/main.ts"]
