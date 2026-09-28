#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CLI=(node "$PROJECT_DIR/packages/cli/dist/bin.js")

usage() {
  cat <<'EOF'
Usage: ./start.sh [start|stop|restart|status] [--no-build]

Commands:
  start      Build and start the daemon (default)
  stop       Stop the daemon
  restart    Stop, build, and start the daemon
  status     Show daemon, browser, and X login status

Options:
  --no-build Skip pnpm install/build checks
EOF
}

ACTION="start"
BUILD=true

for argument in "$@"; do
  case "$argument" in
    start|stop|restart|status) ACTION="$argument" ;;
    --no-build) BUILD=false ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $argument" >&2; usage >&2; exit 2 ;;
  esac
done

cd "$PROJECT_DIR"

if [[ "$ACTION" == "stop" ]]; then
  "${CLI[@]}" daemon stop
  exit 0
fi

if [[ "$ACTION" == "restart" ]]; then
  "${CLI[@]}" daemon stop
fi

if [[ "$BUILD" == true && "$ACTION" != "status" ]]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js 20 or newer is required." >&2
    exit 1
  fi
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "pnpm is required. Install it with: corepack enable" >&2
    exit 1
  fi
  if [[ ! -d node_modules ]]; then
    echo "Installing dependencies..."
    pnpm install --frozen-lockfile
  fi
  echo "Building open-x..."
  pnpm build
fi

if [[ "$ACTION" == "start" || "$ACTION" == "restart" ]]; then
  "${CLI[@]}" setup
  "${CLI[@]}" daemon start
fi

echo
"${CLI[@]}" status
