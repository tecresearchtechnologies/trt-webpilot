#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm run lint
npm run format:check
npm run typecheck:dashboard
npm run build:all
npm test

echo "All verification steps passed."
