#!/usr/bin/env bash
# Installs a systemd user timer that runs autopost.mjs:
# every hour from 07:00 to 23:00, and at 01:00 and 04:00 overnight (local time).
#
#   scripts/autopost/install.sh            install and enable
#   scripts/autopost/install.sh --disable  stop and disable (units are kept)
#   scripts/autopost/install.sh --remove   stop, disable and delete the units
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$HERE/../.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
NAME="open-x-autopost"

case "${1:-}" in
  --disable)
    systemctl --user disable --now "$NAME.timer"
    echo "Autopost disabled."
    exit 0
    ;;
  --remove)
    systemctl --user disable --now "$NAME.timer" 2>/dev/null || true
    rm -f "$UNIT_DIR/$NAME.service" "$UNIT_DIR/$NAME.timer"
    systemctl --user daemon-reload
    echo "Autopost removed."
    exit 0
    ;;
  "") ;;
  *) echo "Unknown argument: $1" >&2; exit 2 ;;
esac

NODE_BIN="$(command -v node)"
CLAUDE_BIN="$(command -v claude || echo "$HOME/.local/bin/claude")"
mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/$NAME.service" <<EOF
[Unit]
Description=open-x: generate and publish one X post

[Service]
Type=oneshot
WorkingDirectory=$PROJECT_DIR
Environment=PATH=$(dirname "$NODE_BIN"):$(dirname "$CLAUDE_BIN"):/usr/local/bin:/usr/bin:/bin
Environment=AUTOPOST_CLAUDE=$CLAUDE_BIN
ExecStart=$NODE_BIN $PROJECT_DIR/scripts/autopost/autopost.mjs
TimeoutStartSec=30min
EOF

cat > "$UNIT_DIR/$NAME.timer" <<EOF
[Unit]
Description=open-x autopost schedule

[Timer]
OnCalendar=*-*-* 07..23:00:00
OnCalendar=*-*-* 01,04:00:00
Persistent=false

[Install]
WantedBy=timers.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$NAME.timer"
# Lets the timer run without an open login session.
loginctl enable-linger "$USER" 2>/dev/null || echo "Note: could not enable lingering; the timer only runs while you are logged in."
systemctl --user list-timers "$NAME.timer" --no-pager
