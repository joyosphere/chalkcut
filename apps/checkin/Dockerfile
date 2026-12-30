# BuildKit selects the target architecture, including linux/arm64 for Seoul ECS.
FROM node:26.15.1-bookworm-slim AS build
WORKDIR /app
COPY . .
RUN npm ci --include=optional && npm run build -w @chalkcut/web && npm run build:server -w @chalkcut/checkin
RUN npm prune --omit=dev --ignore-scripts

FROM node:26.15.1-bookworm-slim AS runtime
ARG RELEASE_SHA=local
ENV RELEASE_SHA=$RELEASE_SHA NODE_EXTRA_CA_CERTS=/app/rds-ap-northeast-2-bundle.pem
ENV NODE_ENV=production PORT=8080 STATIC_ROOT=/app/apps/web/dist
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/checkin/package.json ./apps/checkin/package.json
COPY --from=build --chown=node:node /app/apps/clip-library/package.json ./apps/clip-library/package.json
COPY --from=build --chown=node:node /app/apps/clip-library/server/.build/src ./apps/clip-library/server/.build/src
COPY --from=build --chown=node:node /app/apps/checkin/server/.build ./apps/checkin/server/.build
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/packages/db/migrations ./packages/db/migrations
COPY --from=build --chown=node:node /app/apps/checkin/server/certs/rds-ap-northeast-2-bundle.pem ./rds-ap-northeast-2-bundle.pem
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
CMD ["node", "apps/checkin/server/.build/checkin/server/src/main.js"]
