#!/bin/bash
# One-time macOS permission setup for the Telegram terminal bot.
# Run once:  npm run setup:macos
# When popups appear, click ALLOW. Same Node path as LaunchAgent avoids repeat prompts.

set -e
NODE="/opt/homebrew/bin/node"
PROJECT="/Users/fe.tony/reviewcode/my2026/june/telegram-open-terminal"

echo "=== Telegram bot — macOS permissions (one time) ==="
echo ""
echo "Node binary: $NODE"
echo "If macOS asks, click ALLOW for:"
echo "  • node → Terminal"
echo "  • node → System Events   (required for /agent and /key)"
echo ""

if [[ ! -x "$NODE" ]]; then
  echo "ERROR: $NODE not found. Update NODE path in scripts/start-bot.sh"
  exit 1
fi

echo "1/3 Testing Terminal control (Automation)..."
osascript -e 'tell application "Terminal" to activate' >/dev/null
osascript -e 'tell application "Terminal" to get name' >/dev/null
echo "    OK — Terminal automation works."

echo ""
echo "2/3 Testing keyboard/System Events (fixes /agent popups)..."
echo "    Click ALLOW if a dialog appears now."
"$NODE" -e "
const {spawn}=require('child_process');
const p=spawn('osascript',['-e','tell application \"System Events\" to keystroke return']);
p.on('close',c=>process.exit(c===0?0:1));
" && echo "    OK — System Events works." || echo "    WARN — allow node → System Events in settings below."

echo ""
echo "3/3 Opening Privacy settings — enable Node for Terminal + System Events:"
echo "    System Settings → Privacy & Security → Automation"
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation" 2>/dev/null \
  || open "/System/Applications/System Settings.app"

echo ""
echo "Also check (usually not required after this change):"
echo "  Privacy & Security → Accessibility — only if you use iTerm capture"
echo ""
echo "Important: Always start the bot via LaunchAgent or:"
echo "  $PROJECT/scripts/start-bot.sh"
echo "Using a different 'node' path triggers new popups."
echo ""
echo "Done. Restart bot: launchctl kickstart -k gui/$(id -u)/com.fe.tony.telegram-open-terminal"
