#!/bin/bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$DIR/TelegramBotTray"
swiftc -O \
  -o "$OUT" \
  "$DIR/main.swift" \
  -framework AppKit \
  -framework Cocoa
chmod +x "$OUT"
echo "Built $OUT"
