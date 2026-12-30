# syntax=docker/dockerfile:1

# TRT WebPilot — self-hostable AI browser automation platform
# Build: docker build -t trt-webpilot:0.1.0 .
# Run:   docker run --rm -p 127.0.0.1:4310:4310 -v trt-webpilot-data:/data trt-webpilot:0.1.0

FROM node:22.15-bookworm-slim AS build
WORKDIR /app
ENV NODE_OPTIONS=--max-old-space-size=4096
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/dashboard/package.json apps/dashboard/package.json
COPY packages ./packages
RUN npm ci
COPY . .
RUN npm run build:all

FROM node:22.15-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=4096 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    WEBPILOT_DATA_DIR=/data \
    WEBPILOT_API_HOST=0.0.0.0 \
    WEBPILOT_API_PORT=4310 \
    WEBPILOT_BROWSER=chromium \
    WEBPILOT_HEADLESS=true

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 webpilot \
    && useradd --system --uid 10001 --gid webpilot --home-dir /data --create-home webpilot \
    && mkdir -p /ms-playwright /data \
    && chown -R webpilot:webpilot /ms-playwright /data

COPY --from=build --chown=webpilot:webpilot /app /app
RUN npx playwright install-deps chromium && rm -rf /var/lib/apt/lists/*

USER webpilot
RUN npx playwright install chromium

VOLUME ["/data"]
EXPOSE 4310
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4310/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "packages/trt-webpilot/dist/cli.js", "start"]
