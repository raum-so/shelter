FROM node:26-alpine@sha256:e88a35be04478413b7c71c455cd9865de9b9360e1f43456be5951032d7ac1a66 AS build

WORKDIR /app
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/cli/package.json apps/cli/package.json
COPY apps/mcp/package.json apps/mcp/package.json
COPY packages/client/package.json packages/client/package.json
RUN npm ci

COPY apps/server apps/server
COPY apps/web apps/web
COPY apps/cli apps/cli
COPY apps/mcp apps/mcp
COPY packages/client packages/client
COPY plugins/shelter plugins/shelter
COPY .agents/plugins/marketplace.json .agents/plugins/marketplace.json
COPY ops/build-marketplace.mjs ops/build-marketplace.mjs
COPY LICENSE ./
RUN npm run build
RUN npm prune --omit=dev --ignore-scripts

FROM node:26-alpine@sha256:e88a35be04478413b7c71c455cd9865de9b9360e1f43456be5951032d7ac1a66 AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=7080 \
    DATA_DIR=/data \
    WEB_DIST=/app/apps/web/dist

RUN apk add --no-cache ca-certificates chromium docker-cli docker-cli-buildx git tini
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/package.json ./apps/server/package.json
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/server/assets ./apps/server/assets
COPY --from=build /app/apps/web/dist ./apps/web/dist

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "apps/server/dist/index.js", "api"]
