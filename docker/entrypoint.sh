#!/usr/bin/env bash
set -euo pipefail
# Creates config.json and the internal daemon token on first start; keeps existing values.
node /app/packages/cli/dist/bin.js setup >/dev/null || true
# A pid file copied from another machine or left by a crash is meaningless inside the container.
rm -f "$HOME/.config/open-x/daemon.pid"
# Chromium's profile lock names the host that took it; a recreated container has a new hostname and would
# refuse the profile. Only one daemon uses this volume, so a lock present at startup is always stale.
rm -f "$HOME/.config/open-x/browser-profile/"Singleton{Lock,Cookie,Socket}
exec "$@"
