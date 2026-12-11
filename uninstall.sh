#!/usr/bin/env bash
set -euo pipefail

AGY_BAR_HOME="${AGY_BAR_HOME:-$HOME/.agy-bar}"
PLUGIN_DIR="$HOME/.gemini/config/plugins/agy-bar"
APP_BUNDLE="$HOME/Applications/AgyBar.app"
PLIST_PATH="$HOME/Library/LaunchAgents/com.agybar.menubar.plist"
UID_NUM="$(id -u)"
PURGE=0

for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    -h|--help)
      echo "Usage: bash uninstall.sh [--purge]"
      echo "  --purge   Also delete ~/.agy-bar config and cache directory"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

echo "==> Stopping AGY Bar Menu Bar app & LaunchAgent"
launchctl bootout "gui/$UID_NUM/com.agybar.menubar" >/dev/null 2>&1 || true
pkill -f "$APP_BUNDLE/Contents/MacOS/AgyBar" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"
rm -rf "$APP_BUNDLE"

echo "==> Removing Antigravity plugin ($PLUGIN_DIR)"
rm -rf "$PLUGIN_DIR"

if [[ "$PURGE" -eq 1 ]]; then
  echo "==> Purging runtime & config directory ($AGY_BAR_HOME)"
  rm -rf "$AGY_BAR_HOME"
else
  echo "==> Kept $AGY_BAR_HOME (run with --purge to remove config/cache)"
fi

echo "AGY Bar uninstalled cleanly."
