#!/usr/bin/env bash
# Install OpenClaude as a system daemon (macOS LaunchAgent or Linux systemd)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

info() { echo -e "${BLUE}[INFO]${NC} $1"; }
ok()   { echo -e "${GREEN}[OK]${NC} $1"; }
fail() { echo -e "${RED}[FAIL]${NC} $1"; }

# Check build exists
if [ ! -f "$PROJECT_DIR/dist/relay.js" ]; then
    fail "Build not found. Run 'npm run build' first."
    exit 1
fi

# Check .env exists
if [ ! -f "$PROJECT_DIR/.env" ]; then
    fail ".env file not found. Run 'npm run setup' first."
    exit 1
fi

# Detect Node.js path
NODE_PATH=$(which node)
if [ -z "$NODE_PATH" ]; then
    fail "Node.js not found on PATH."
    exit 1
fi

OS=$(uname -s)

if [ "$OS" = "Darwin" ]; then
    # macOS LaunchAgent
    PLIST_NAME="com.openclaude.relay"
    PLIST_SRC="$PROJECT_DIR/daemon/com.openclaude.relay.plist"
    PLIST_DST="$HOME/Library/LaunchAgents/$PLIST_NAME.plist"

    info "Installing macOS LaunchAgent..."

    # Create logs directory
    mkdir -p "$HOME/.openclaude/logs"

    # Generate plist from template
    sed \
        -e "s|__NODE_PATH__|$NODE_PATH|g" \
        -e "s|__PROJECT_DIR__|$PROJECT_DIR|g" \
        -e "s|__HOME__|$HOME|g" \
        "$PLIST_SRC" > "$PLIST_DST"

    ok "Installed plist: $PLIST_DST"

    # Unload if already loaded
    launchctl unload "$PLIST_DST" 2>/dev/null || true

    # Load
    launchctl load "$PLIST_DST"
    ok "LaunchAgent loaded: $PLIST_NAME"

    echo ""
    echo "OpenClaude is now running as a macOS LaunchAgent."
    echo "It will auto-start on login and restart on crash."
    echo ""
    echo "Commands:"
    echo "  launchctl list | grep openclaude    # Check status"
    echo "  launchctl unload $PLIST_DST         # Stop"
    echo "  launchctl load $PLIST_DST           # Start"
    echo "  tail -f ~/.openclaude/logs/daemon.out.log  # View logs"

elif [ "$OS" = "Linux" ]; then
    # Linux systemd user service
    SERVICE_NAME="openclaude"
    SERVICE_SRC="$PROJECT_DIR/daemon/openclaude.service"
    SERVICE_DIR="$HOME/.config/systemd/user"
    SERVICE_DST="$SERVICE_DIR/$SERVICE_NAME.service"

    info "Installing Linux systemd user service..."

    mkdir -p "$SERVICE_DIR"
    mkdir -p "$HOME/.openclaude/logs"

    # Get current user/group
    CURRENT_USER=$(whoami)
    CURRENT_GROUP=$(id -gn)

    # Generate service file from template
    sed \
        -e "s|__NODE_PATH__|$NODE_PATH|g" \
        -e "s|__PROJECT_DIR__|$PROJECT_DIR|g" \
        -e "s|__HOME__|$HOME|g" \
        -e "s|__USER__|$CURRENT_USER|g" \
        -e "s|__GROUP__|$CURRENT_GROUP|g" \
        "$SERVICE_SRC" > "$SERVICE_DST"

    ok "Installed service: $SERVICE_DST"

    # Reload and start
    systemctl --user daemon-reload
    systemctl --user enable "$SERVICE_NAME"
    systemctl --user start "$SERVICE_NAME"
    ok "Service started: $SERVICE_NAME"

    echo ""
    echo "OpenClaude is now running as a systemd user service."
    echo "It will auto-start on login and restart on crash."
    echo ""
    echo "Commands:"
    echo "  systemctl --user status openclaude    # Check status"
    echo "  systemctl --user stop openclaude      # Stop"
    echo "  systemctl --user start openclaude     # Start"
    echo "  journalctl --user -u openclaude -f    # View logs"

else
    fail "Unsupported OS: $OS. Only macOS and Linux are supported."
    exit 1
fi
