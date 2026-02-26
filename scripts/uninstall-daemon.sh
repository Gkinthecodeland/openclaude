#!/usr/bin/env bash
# Uninstall OpenClaude system daemon

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m'

info() { echo -e "${BLUE}[INFO]${NC} $1"; }
ok()   { echo -e "${GREEN}[OK]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }

OS=$(uname -s)

if [ "$OS" = "Darwin" ]; then
    PLIST_NAME="com.openclaude.relay"
    PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_NAME.plist"

    info "Uninstalling macOS LaunchAgent..."

    if [ -f "$PLIST_PATH" ]; then
        launchctl unload "$PLIST_PATH" 2>/dev/null || true
        rm -f "$PLIST_PATH"
        ok "Removed LaunchAgent: $PLIST_NAME"
    else
        warn "LaunchAgent not found: $PLIST_PATH"
    fi

elif [ "$OS" = "Linux" ]; then
    SERVICE_NAME="openclaude"
    SERVICE_PATH="$HOME/.config/systemd/user/$SERVICE_NAME.service"

    info "Uninstalling systemd user service..."

    if [ -f "$SERVICE_PATH" ]; then
        systemctl --user stop "$SERVICE_NAME" 2>/dev/null || true
        systemctl --user disable "$SERVICE_NAME" 2>/dev/null || true
        rm -f "$SERVICE_PATH"
        systemctl --user daemon-reload
        ok "Removed service: $SERVICE_NAME"
    else
        warn "Service file not found: $SERVICE_PATH"
    fi

else
    echo "Unsupported OS: $OS"
    exit 1
fi

echo ""
echo "OpenClaude daemon has been uninstalled."
echo ""
echo "Note: Data in ~/.openclaude/ was NOT removed."
echo "To remove all data: rm -rf ~/.openclaude/"
