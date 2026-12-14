# syntax=docker/dockerfile:1
ARG NODE_VERSION=24.22.0
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY tsconfig*.json vite.config.ts index.html ./
COPY public ./public
COPY src ./src
COPY server ./server
RUN mkdir /data && npm run build && \
    ./node_modules/.bin/esbuild dist-server/server/index.js --bundle \
    --platform=node --target=node24 --format=cjs --outfile=server.cjs

# Only copy target binaries. Neither architecture needs emulation.
FROM node:${NODE_VERSION}-alpine AS node
FROM scratch AS runtime
COPY --from=node /lib/ld-musl-*.so.1 /lib/
COPY --from=node /usr/lib/libgcc_s.so.1 /usr/lib/libstdc++.so.6 /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /etc/passwd /etc/group /etc/
COPY --from=node /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build --chown=1000:1000 /data/ /data/
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
ENV SQLITE_PATH=/data/pairwise.sqlite
WORKDIR /app
COPY --from=build /app/server.cjs ./
COPY --from=build /app/dist ./dist
VOLUME ["/data"]
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then(r => process.exit(r.ok ? 0 : 1))"]
CMD ["node", "server.cjs"]
