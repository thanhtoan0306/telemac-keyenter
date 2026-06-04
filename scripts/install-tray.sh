#!/bin/bash
# Install menu bar tray (Node + systray2) and its LaunchAgent.
set -euo pipefail

PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="${NODE:-/opt/homebrew/bin/node}"
TRAY_PLIST_SRC="$PROJECT/launchd/com.fe.tony.telegram-bot-tray.plist"
TRAY_PLIST_DST="$HOME/Library/LaunchAgents/com.fe.tony.telegram-bot-tray.plist"
BOT_PLIST_SRC="$PROJECT/launchd/com.fe.tony.telegram-open-terminal.plist"
BOT_PLIST_DST="$HOME/Library/LaunchAgents/com.fe.tony.telegram-open-terminal.plist"
LABEL="com.fe.tony.telegram-bot-tray"
DOMAIN="gui/$(id -u)"

if [[ ! -x "$NODE" ]]; then
  echo "ERROR: Node not found at $NODE"
  exit 1
fi

cd "$PROJECT"
npm install --omit=dev 2>/dev/null || npm install

chmod +x "$PROJECT/scripts/bot-control.sh"

# Patch plist paths for this machine
sed "s|/Users/fe.tony/reviewcode/my2026/june/telegram-open-terminal|$PROJECT|g" \
  "$TRAY_PLIST_SRC" > "$TRAY_PLIST_DST"

mkdir -p "$HOME/Library/LaunchAgents"
cp "$BOT_PLIST_SRC" "$BOT_PLIST_DST"
sed -i '' "s|/Users/fe.tony/reviewcode/my2026/june/telegram-open-terminal|$PROJECT|g" "$BOT_PLIST_DST" 2>/dev/null \
  || sed -i "s|/Users/fe.tony/reviewcode/my2026/june/telegram-open-terminal|$PROJECT|g" "$BOT_PLIST_DST"

# Ensure tray plist runs the right node
/usr/libexec/PlistBuddy -c "Set :ProgramArguments:0 $NODE" "$TRAY_PLIST_DST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :ProgramArguments:1 $PROJECT/tray/index.js" "$TRAY_PLIST_DST" 2>/dev/null || true

launchctl bootout "$DOMAIN" "$TRAY_PLIST_DST" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$TRAY_PLIST_DST"

echo ""
echo "Menu bar tray installed."
echo "  • Look for the Bot icon in the menu bar (top right)"
echo "  • Click it → Turn Bot On / Off"
echo ""
echo "Manual test: TELEGRAM_BOT_PROJECT=\"$PROJECT\" $NODE tray/index.js"
echo "Tray logs:   $PROJECT/logs/tray-stderr.log"
