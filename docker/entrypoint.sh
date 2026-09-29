#!/usr/bin/env bash
set -euo pipefail
# Creates config.json and the internal daemon token on first start; keeps existing values.
node /app/packages/cli/dist/bin.js setup >/dev/null || true
# A pid file copied from another machine or left by a crash is meaningless inside the container.
rm -f "$HOME/.config/open-x/daemon.pid"
exec "$@"
