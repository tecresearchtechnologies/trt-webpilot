# Docker image

Build and run the image from the repository root (the `Dockerfile` lives there):

```bash
docker build -t trt-webpilot:0.1.0 .
docker run --rm -p 127.0.0.1:4310:4310 -v trt-webpilot-data:/data trt-webpilot:0.1.0
```

The image installs Playwright Chromium, runs as the unprivileged `webpilot` user (UID 10001), writes state to `/data`, and exposes a healthcheck against `/api/health`. The API token is generated at `/data/api-token` on first start unless `WEBPILOT_API_TOKEN` is supplied.

For day-to-day deployment use [../compose/README.md](../compose/README.md) instead of raw `docker run`. Published images are available at `ghcr.io/tecresearchtechnologies/trt-webpilot` once a release is published.
