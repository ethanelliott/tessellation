# Build from the repository root:
#   docker build -f apps/example/Dockerfile -t example-projects .

FROM node:26-slim AS build
WORKDIR /repo
RUN npm install --global pnpm@12.23.0

# Dependencies first, so source changes reuse this layer.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/http/package.json packages/http/
COPY packages/postgres/package.json packages/postgres/
COPY packages/bullmq/package.json packages/bullmq/
COPY apps/example/package.json apps/example/
COPY benchmarks/http/package.json benchmarks/http/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm nx run-many --target=build --projects=core,http,postgres \
 && pnpm --filter @tessellation/example deploy --prod /app

# uWebSockets.js ships binaries for every platform: keep this one only.
RUN cd /app \
 && keep="uws_$(node -p "process.platform + '_' + process.arch + '_' + process.versions.modules").node" \
 && find node_modules -name 'uws_*.node' ! -name "$keep" -delete \
 && find node_modules -name '*.map' -delete

FROM node:26-slim
ENV NODE_ENV=production \
    TESSELLATION_PROFILES=prod
WORKDIR /app
COPY --from=build --chown=node:node /app ./
USER node
# 3000: API and WebSockets. 8081: probes and /metrics.
EXPOSE 3000 8081
# Node runs the TypeScript sources directly; the stop signal is SIGTERM.
CMD ["node", "src/main.ts"]
