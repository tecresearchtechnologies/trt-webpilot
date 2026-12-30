# Installation

## Requirements

- Node.js `>=22.15.0`
- npm (on Windows, use `npm.cmd` if PowerShell blocks `npm.ps1`)
- Playwright Chromium: `npm run install-browsers`

## From source

```bash
git clone https://github.com/tecresearchtechnologies/trt-webpilot.git
cd trt-webpilot
npm install
npm run install-browsers
npm run build:all
```

## Run

- MCP stdio server: `node packages/trt-webpilot/dist/cli.js mcp`
- REST API and dashboard: `node packages/trt-webpilot/dist/cli.js start` — then open <http://127.0.0.1:4310/>
- Diagnostics: `node packages/trt-webpilot/dist/cli.js doctor`

On Windows PowerShell, use `npm.cmd` in place of `npm` for npm commands if script execution is restricted.

## Docker Compose

From the repository root:

```bash
docker compose up --build -d
```

The service is published on `127.0.0.1:4310` by default and stores persistent data in the `webpilot-data` volume. Configure optional settings through a local `.env` file; see `.env.example`.

## Install from npm or GHCR

These commands are available after the corresponding v0.1.0 packages have been successfully published:

```bash
npm install -g @trt-services/trt-webpilot
docker pull ghcr.io/tecresearchtechnologies/trt-webpilot:v0.1.0
```

See [docs/guides/CONFIGURATION.md](docs/guides/CONFIGURATION.md) for environment variables and security settings.
