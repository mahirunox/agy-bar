#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
AGY_BAR_HOME="${AGY_BAR_HOME:-$HOME/.agy-bar}"
PLUGIN_DIR="$HOME/.gemini/config/plugins/agy-bar"
APP_BUNDLE="$HOME/Applications/AgyBar.app"
LAUNCH_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$LAUNCH_DIR/com.agybar.menubar.plist"
UID_NUM="$(id -u)"

INSTALL_PLUGIN=1
INSTALL_MENUBAR=1
INSTALL_AUTOSTART=1
START_MENUBAR=1

for arg in "$@"; do
  case "$arg" in
    --no-plugin) INSTALL_PLUGIN=0 ;;
    --no-menubar) INSTALL_MENUBAR=0 ;;
    --no-autostart) INSTALL_AUTOSTART=0 ;;
    --no-start) START_MENUBAR=0 ;;
    -h|--help)
      echo "Usage: bash install.sh [--no-plugin] [--no-menubar] [--no-autostart] [--no-start]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: AGY Bar installer currently targets macOS." >&2
  exit 1
fi

find_working_node() {
  local cand
  for cand in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -n "$cand" && -x "$cand" ]] && "$cand" -v >/dev/null 2>&1; then
      echo "$cand"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(find_working_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "Error: working Node.js (>= 20) not found in PATH or Homebrew." >&2
  exit 1
fi

if [[ "$INSTALL_MENUBAR" -eq 1 && ! -x /usr/bin/swiftc ]]; then
  echo "Error: /usr/bin/swiftc not found. Install Xcode Command Line Tools or pass --no-menubar." >&2
  exit 1
fi

echo "==> 1. Syncing shared telemetry engine & sidecar to $AGY_BAR_HOME"
mkdir -p "$AGY_BAR_HOME/core" "$AGY_BAR_HOME/bin" "$AGY_BAR_HOME/sidecar" "$AGY_BAR_HOME/logs"
rm -rf "$AGY_BAR_HOME/core" "$AGY_BAR_HOME/sidecar"
mkdir -p "$AGY_BAR_HOME/core" "$AGY_BAR_HOME/sidecar"
cp "$SRC_DIR"/core/*.mjs "$AGY_BAR_HOME/core/"
cp "$SRC_DIR/bin/agy-bar" "$AGY_BAR_HOME/bin/agy-bar"
chmod +x "$AGY_BAR_HOME/bin/agy-bar"
cp -R "$SRC_DIR/sidecar/." "$AGY_BAR_HOME/sidecar/"
printf '%s\n' "$NODE_BIN" > "$AGY_BAR_HOME/node-path.txt"

if [[ "$INSTALL_PLUGIN" -eq 1 ]]; then
  echo "==> 2. Installing Antigravity UI plugin to $PLUGIN_DIR"
  mkdir -p "$PLUGIN_DIR/assets" "$PLUGIN_DIR/skills/agy-bar" "$PLUGIN_DIR/sidecars/agy_bar_panel"
  cp "$SRC_DIR/agy-plugin/plugin.json" "$PLUGIN_DIR/plugin.json"
  cp "$SRC_DIR/agy-plugin/assets/logo.svg" "$PLUGIN_DIR/assets/logo.svg"
  cp "$SRC_DIR/agy-plugin/skills/agy-bar/SKILL.md" "$PLUGIN_DIR/skills/agy-bar/SKILL.md"
  sed \
    -e "s|__NODE_BIN__|$NODE_BIN|g" \
    -e "s|__AGY_BAR_HOME__|$AGY_BAR_HOME|g" \
    "$SRC_DIR/agy-plugin/sidecars/agy_bar_panel/sidecar.json" \
    > "$PLUGIN_DIR/sidecars/agy_bar_panel/sidecar.json"
fi

if [[ "$INSTALL_MENUBAR" -eq 1 ]]; then
  echo "==> 3. Compiling native macOS Menu Bar app ($APP_BUNDLE)"
  mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources"
  cp "$SRC_DIR/macos-menubar/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
  /usr/bin/swiftc \
    -O \
    -framework AppKit \
    -framework SwiftUI \
    -framework Combine \
    "$SRC_DIR/macos-menubar/main.swift" \
    -o "$APP_BUNDLE/Contents/MacOS/AgyBar"
  /usr/bin/codesign --force --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

  if [[ "$INSTALL_AUTOSTART" -eq 1 ]]; then
    echo "==> 4. Installing LaunchAgent ($PLIST_PATH)"
    mkdir -p "$LAUNCH_DIR"
    sed "s|__HOME__|$HOME|g" "$SRC_DIR/launchd/com.agybar.menubar.plist" > "$PLIST_PATH"
  fi

  if [[ "$START_MENUBAR" -eq 1 ]]; then
    echo "==> 5. Starting AGY Bar Menu Bar app"
    pkill -f "$APP_BUNDLE/Contents/MacOS/AgyBar" >/dev/null 2>&1 || true
    if [[ "$INSTALL_AUTOSTART" -eq 1 && -f "$PLIST_PATH" ]]; then
      launchctl bootout "gui/$UID_NUM/com.agybar.menubar" >/dev/null 2>&1 || true
      sleep 0.3
      if ! launchctl bootstrap "gui/$UID_NUM" "$PLIST_PATH" >/dev/null 2>&1; then
        open "$APP_BUNDLE"
      fi
    else
      open "$APP_BUNDLE"
    fi
  fi
fi

echo ""
echo "Done! AGY Bar installed cleanly (zero app.asar modification, zero CDP injection)."
echo "  - CLI       : $AGY_BAR_HOME/bin/agy-bar snapshot"
if [[ "$INSTALL_PLUGIN" -eq 1 ]]; then
  echo "  - AGY Plugin: $PLUGIN_DIR (enable in Antigravity Customizations -> Plugins)"
fi
if [[ "$INSTALL_MENUBAR" -eq 1 ]]; then
  echo "  - Menu Bar  : $APP_BUNDLE"
fi
