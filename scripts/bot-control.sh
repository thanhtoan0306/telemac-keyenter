#!/bin/bash
# Start / stop / status for the Telegram bot LaunchAgent.
set -euo pipefail

LABEL="${BOT_LAUNCH_LABEL:-com.fe.tony.telegram-open-terminal}"
PLIST="${BOT_LAUNCH_PLIST:-$HOME/Library/LaunchAgents/com.fe.tony.telegram-open-terminal.plist}"
DOMAIN="gui/$(id -u)"
SERVICE="$DOMAIN/$LABEL"

cmd="${1:-status}"

is_loaded() {
  launchctl print "$SERVICE" &>/dev/null
}

is_running() {
  if ! is_loaded; then
    return 1
  fi
  local pid
  pid="$(launchctl print "$SERVICE" 2>/dev/null | awk -F'= ' '/^[[:space:]]*pid = / {print $2; exit}')"
  [[ -n "$pid" && "$pid" != "0" ]]
}

case "$cmd" in
  status)
    if is_running; then
      echo running
    elif is_loaded; then
      echo loaded
    else
      echo stopped
    fi
    ;;
  start)
    if [[ ! -f "$PLIST" ]]; then
      echo "Plist not found: $PLIST" >&2
      exit 1
    fi
    if is_loaded; then
      launchctl kickstart -k "$SERVICE" 2>/dev/null || launchctl enable "$SERVICE" 2>/dev/null || true
    else
      launchctl bootstrap "$DOMAIN" "$PLIST"
    fi
    ;;
  stop)
    if is_loaded; then
      launchctl bootout "$DOMAIN" "$PLIST" 2>/dev/null || true
    fi
    ;;
  restart)
    "$0" stop
    sleep 0.5
    "$0" start
    ;;
  *)
    echo "Usage: $0 {status|start|stop|restart}" >&2
    exit 1
    ;;
esac
