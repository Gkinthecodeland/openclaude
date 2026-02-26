# OpenClaude

Replace OpenClaw with Claude Code + Telegram. Always-on AI assistant using your Claude Max plan.

OpenClaude is a lightweight relay that connects your Telegram bot to the `claude` CLI running on your machine. No API keys needed -- it uses Claude Code's own authentication (Max plan setup-token auth via macOS Keychain).

## How It Works

```
You (Telegram) --> OpenClaude Relay --> claude CLI --> Claude (Max plan)
                                    <--            <--
```

1. You send a message to your Telegram bot
2. OpenClaude receives it and spawns `claude -p` with your message
3. Claude processes it using your Max plan auth
4. The response is sent back to Telegram

## Features

- **Text messages**: Send any prompt to Claude via Telegram
- **Photo analysis**: Send photos for Claude's vision capabilities
- **Voice messages**: Transcribed locally via whisper.cpp (optional)
- **Session management**: Multi-turn conversations with automatic session tracking
- **Memory**: Persistent context injected into prompts automatically
- **Scheduled tasks**: Cron-based scheduled prompts (morning briefing, health checks)
- **Agent support**: Use custom Claude agents (`/agent reviewer check my code`)
- **Health monitoring**: System and service health checks
- **Security**: User whitelist, no open access
- **Auto-restart**: macOS LaunchAgent or Linux systemd with crash recovery

## Prerequisites

- **Node.js 20+** and npm
- **Claude Code CLI** installed and authenticated (`claude --version` should work)
- **Claude Max plan** (setup-token auth, no API key needed)
- **Telegram bot** (create via @BotFather)
- Optional: ffmpeg + whisper.cpp for voice message transcription

## Quick Start

```bash
# Clone
git clone https://github.com/Gkinthecodeland/openclaude.git
cd openclaude

# Interactive setup (creates bot config, installs deps, builds)
npm run setup

# Or manual setup:
cp .env.example .env
# Edit .env with your bot token and user ID
npm install
npm run build

# Run in foreground (development)
npm run dev

# Run as daemon
npm start
```

## Configuration

### Environment Variables (.env)

| Variable | Required | Description |
|----------|----------|-------------|
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token from @BotFather |
| `ALLOWED_USER_IDS` | Yes | Comma-separated Telegram user IDs |
| `CLAUDE_CLI_PATH` | No | Path to claude binary (auto-detected) |
| `CLAUDE_MODEL` | No | Claude model to use |
| `LOG_LEVEL` | No | debug, info, warn, error (default: info) |
| `MAX_CONCURRENT_SESSIONS` | No | Max parallel Claude sessions (default: 3) |
| `SESSION_TIMEOUT_MINUTES` | No | Session expiry (default: 30) |
| `QUIET_HOURS` | No | No scheduled tasks window (e.g., 23:00-07:00) |

### YAML Config (config/config.yaml)

Copy `config/config.example.yaml` to `config/config.yaml` for advanced options including scheduled tasks, health check intervals, and logging settings.

## Bot Commands

| Command | Description |
|---------|-------------|
| `/start` | Show help and available commands |
| `/new` | Reset session (start fresh conversation) |
| `/health` | Run system health check |
| `/memory` | List stored memories |
| `/remember <key> <value>` | Store a memory |
| `/forget <key>` | Delete a memory |
| `/agent <name> <prompt>` | Use a specific Claude agent |
| `/status` | Show bot status |

## System Service

### macOS (LaunchAgent)

```bash
# Install (auto-start on login, restart on crash)
npm run install-daemon

# Manual control
launchctl list | grep openclaude
launchctl unload ~/Library/LaunchAgents/com.openclaude.relay.plist
launchctl load ~/Library/LaunchAgents/com.openclaude.relay.plist

# Uninstall
npm run uninstall-daemon
```

### Linux (systemd)

```bash
# Install
npm run install-daemon

# Manual control
systemctl --user status openclaude
systemctl --user stop openclaude
systemctl --user start openclaude

# Uninstall
npm run uninstall-daemon
```

## Project Structure

```
openclaude/
  src/
    relay.ts          # Core Telegram <-> Claude CLI relay
    daemon.ts         # Daemon start/stop/restart manager
    scheduler.ts      # Cron-based task scheduler
    memory.ts         # Persistent file-based memory
    health.ts         # Health check module
    claude-bridge.ts  # Claude CLI spawn and session management
    config.ts         # Configuration loader (env + yaml)
    logger.ts         # Winston-based logging
    types.ts          # TypeScript type definitions
    __tests__/        # Vitest tests
  config/
    config.example.yaml  # Example config with all options
  daemon/
    com.openclaude.relay.plist  # macOS LaunchAgent template
    openclaude.service          # Linux systemd template
  scripts/
    setup.sh              # Interactive setup wizard
    install-daemon.sh     # Install system service
    uninstall-daemon.sh   # Remove system service
```

## Data Directory (~/.openclaude/)

```
~/.openclaude/
  logs/         # Application logs (rotating)
  memory/       # Persistent memory entries (JSON files)
  sessions/     # Session data
  openclaude.pid  # Daemon PID file
```

## Differences from OpenClaw

| Feature | OpenClaw | OpenClaude |
|---------|----------|------------|
| Architecture | Gateway server + agents | Direct CLI relay |
| Auth | Token sync watchdog | Claude Code's own auth |
| Complexity | Multi-agent, multi-port | Single process |
| Dependencies | Many | Minimal (node-telegram-bot-api, yaml, winston) |
| Token issues | Needs token sync every 30min | None (CLI handles auth) |
| Configuration | Complex | Simple .env + optional YAML |

## Troubleshooting

**Bot not responding?**
1. Run `npm run health` to check connectivity
2. Verify your user ID is in ALLOWED_USER_IDS
3. Check logs: `tail -f ~/.openclaude/logs/openclaude.log`

**Claude CLI not found?**
1. Run `which claude` to find the path
2. Set `CLAUDE_CLI_PATH` in .env

**Session issues?**
1. Send `/new` to reset your session
2. Sessions auto-expire after 30 minutes of inactivity

## License

MIT
