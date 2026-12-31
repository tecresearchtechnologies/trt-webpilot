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
node packages/trt-webpilot/dist/cli.js setup --yes --client none --skip-browser-install
```

## Run

- First-time setup: `node packages/trt-webpilot/dist/cli.js setup` (or `npx @trt-services/trt-webpilot setup`)
- MCP stdio server: `node packages/trt-webpilot/dist/cli.js mcp`
- REST API and dashboard: `node packages/trt-webpilot/dist/cli.js start` — then open <http://127.0.0.1:4310/>
- Diagnostics: `node packages/trt-webpilot/dist/cli.js doctor`
- Effective config (secrets redacted): `node packages/trt-webpilot/dist/cli.js config`

On Windows PowerShell, use `npm.cmd` in place of `npm` for npm commands if script execution is restricted.

## Docker Compose

From the repository root:

```bash
docker compose up --build -d
```

The service is published on `127.0.0.1:4310` by default and stores persistent data in the `webpilot-data` volume. Configure optional settings through a local `.env` file; see `.env.example`.

## Install from npm or GHCR

These commands are available after the corresponding v0.1.1 packages/images have been successfully published by CI:

```bash
npm install -g @trt-services/trt-webpilot
# or run without global install:
npx @trt-services/trt-webpilot setup

docker pull ghcr.io/tecresearchtechnologies/trt-webpilot:v0.1.1
```

## Upgrade

- **npm/global:** `npm install -g @trt-services/trt-webpilot@0.1.1` (or latest published version), then run `trt-webpilot doctor`.
- **npx:** use `npx @trt-services/trt-webpilot@0.1.1 <command>`.
- **Source checkout:** `git pull`, `npm install`, `npm run build:all`, then `node packages/trt-webpilot/dist/cli.js doctor`.
- **Docker:** pull the new tag, recreate the container, keep the `/data` volume.

## Uninstall

- **npm/global:** `npm uninstall -g @trt-services/trt-webpilot`
- **Source checkout:** remove the checkout directory.
- **Local data:** remove your `WEBPILOT_DATA_DIR` (default `./data`) only if you want to delete local DB, API token, profiles, screenshots, exports and logs. Back it up first if needed.
- **MCP client config:** remove the `trt-webpilot` entry from your OpenCode/Claude Desktop config (the setup wizard leaves a `*.bak` backup when it writes).

See [docs/guides/CONFIGURATION.md](docs/guides/CONFIGURATION.md) for environment variables and security settings.
