FROM oven/bun:1.5.0 AS bun

FROM node:26-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo

COPY package.json bun.lock bunfig.toml ./
COPY packages/core/package.json packages/core/
COPY packages/http/package.json packages/http/
COPY packages/orm/package.json packages/orm/
COPY packages/postgres/package.json packages/postgres/
COPY packages/bullmq/package.json packages/bullmq/
COPY apps/example/package.json apps/example/
COPY benchmarks/http/package.json benchmarks/http/
RUN bun install --frozen-lockfile \
 && mkdir /app \
 && tar -c package.json bun.lock bunfig.toml \
      packages/*/package.json apps/*/package.json benchmarks/*/package.json \
  | tar -x -C /app \
 && cd /app \
 && bun install --frozen-lockfile --production --filter @tessellation/example \
 && rm -rf bun.lock packages/bullmq benchmarks

COPY . .
RUN bun nx run-many --target=build --projects=core,http,orm,postgres \
 && for package in core http orm postgres; do \
      tarball="$(cd packages/$package && bun pm pack --quiet --destination /tmp)" \
      && tar -xzf "$tarball" -C /app/packages/$package --strip-components=1; \
    done \
 && cp -r apps/example/src apps/example/config apps/example/migrations \
      /app/apps/example/ \
 && find /app/apps/example/src -name '*.spec.ts' -delete

RUN cd /app \
 && keep="uws_$(node -p "process.platform + '_' + process.arch + '_' + process.versions.modules").node" \
 && find node_modules -name 'uws_*.node' ! -name "$keep" -delete \
 && find node_modules -name '*.map' -delete \
 && find packages -name '*.d.ts.map' -delete

FROM node:26-slim
ENV NODE_ENV=production \
    TESSELLATION_PROFILES=prod
WORKDIR /app/apps/example
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000 8081
CMD ["node", "--enable-source-maps", "src/main.ts"]
