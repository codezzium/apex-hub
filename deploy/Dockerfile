FROM --platform=$BUILDPLATFORM oven/bun:1.4.5 AS web
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile
RUN bun run build:web

FROM oven/bun:1.4.5 AS deps
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-client \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    APEX_HUB_DATA=/data \
    APEX_HUB_HOST=0.0.0.0 \
    APEX_HUB_PORT=8080 \
    APEX_HUB_WEB_DIST=/app/web
COPY --from=deps /app /app
COPY --from=web /src/apps/web/dist /app/web
RUN mkdir -p /data && chown bun:bun /data
ARG APEX_HUB_BUILD=dev
ENV APEX_HUB_BUILD=$APEX_HUB_BUILD
USER bun
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD bun -e "fetch('http://127.0.0.1:' + (process.env.APEX_HUB_PORT ?? '8080') + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["bun", "apps/cli/src/main.ts", "serve"]
