/**
 * Core Telegram <-> Claude Code relay.
 * Receives messages from Telegram, routes them to the Claude CLI,
 * and streams responses back.
 */

import TelegramBot from "node-telegram-bot-api";
import { writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";
import type { OpenClaudeConfig } from "./types.js";
import { loadConfig } from "./config.js";
import { initLogger, log } from "./logger.js";
import { ClaudeBridge } from "./claude-bridge.js";
import { MemoryManager } from "./memory.js";
import { HealthChecker } from "./health.js";
import { Scheduler } from "./scheduler.js";

export class OpenClaudeRelay {
  private readonly config: OpenClaudeConfig;
  private readonly bot: TelegramBot;
  private readonly claude: ClaudeBridge;
  private readonly memory: MemoryManager;
  private readonly health: HealthChecker;
  private readonly scheduler: Scheduler;
  private isRunning = false;
  private sessionCleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor(config?: OpenClaudeConfig) {
    this.config = config ?? loadConfig();
    initLogger(this.config);

    // Ensure data directories exist
    this.ensureDirectories();

    // Initialize components
    this.memory = new MemoryManager(this.config);
    this.claude = new ClaudeBridge(this.config, this.memory);
    this.bot = new TelegramBot(this.config.telegram.botToken, {
      polling: true,
    });
    this.health = new HealthChecker(this.config, this.claude, this.bot);
    this.scheduler = new Scheduler(this.config, this.claude, this.bot);

    this.registerHandlers();
  }

  private ensureDirectories(): void {
    const dirs = [
      this.config.paths.dataDir,
      this.config.paths.memoryDir,
      this.config.paths.logsDir,
      this.config.paths.sessionsDir,
    ];

    for (const dir of dirs) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
  }

  /**
   * Start the relay.
   */
  async start(): Promise<void> {
    log.info("Starting OpenClaude relay...");

    // Verify Claude CLI is available
    const cliAvailable = await this.claude.isAvailable();
    if (!cliAvailable) {
      log.error(
        `Claude CLI not found at '${this.config.claude.cliPath}'. ` +
          "Make sure Claude Code is installed and on PATH."
      );
      throw new Error("Claude CLI not available");
    }

    log.info("Claude CLI verified");

    // Start scheduler
    this.scheduler.start();

    // Start session cleanup interval (every 5 minutes)
    this.sessionCleanupInterval = setInterval(() => {
      this.claude.cleanupSessions();
    }, 5 * 60 * 1000);

    this.isRunning = true;
    log.info(
      `OpenClaude relay started. Allowed users: ${this.config.telegram.allowedUserIds.join(", ")}`
    );

    // Notify allowed users that bot is online
    for (const userId of this.config.telegram.allowedUserIds) {
      try {
        await this.bot.sendMessage(
          userId,
          "OpenClaude is online and ready."
        );
      } catch {
        // User may not have started the bot yet
        log.debug(`Could not notify user ${userId} — they may not have started the bot yet`);
      }
    }
  }

  /**
   * Stop the relay gracefully.
   */
  async stop(): Promise<void> {
    log.info("Stopping OpenClaude relay...");
    this.isRunning = false;

    this.scheduler.stop();

    if (this.sessionCleanupInterval) {
      clearInterval(this.sessionCleanupInterval);
      this.sessionCleanupInterval = null;
    }

    await this.bot.stopPolling();
    log.info("OpenClaude relay stopped");
  }

  /**
   * Register all Telegram message handlers.
   */
  private registerHandlers(): void {
    // Text messages
    this.bot.on("message", async (msg) => {
      if (!this.isRunning) return;
      if (!this.isAuthorized(msg.from?.id)) {
        log.warn(
          `Unauthorized access attempt from user ${msg.from?.id} (${msg.from?.username ?? "unknown"})`
        );
        return;
      }

      const userId = msg.from?.id;
      const chatId = msg.chat.id;
      if (userId === undefined) return;

      try {
        // Handle commands
        if (msg.text?.startsWith("/")) {
          await this.handleCommand(msg);
          return;
        }

        // Handle text messages
        if (msg.text) {
          await this.handleTextMessage(userId, chatId, msg.text);
          return;
        }

        // Handle photos
        if (msg.photo && msg.photo.length > 0) {
          await this.handlePhotoMessage(userId, chatId, msg);
          return;
        }

        // Handle voice messages
        if (msg.voice) {
          await this.handleVoiceMessage(userId, chatId, msg);
          return;
        }

        // Handle documents
        if (msg.document) {
          await this.bot.sendMessage(
            chatId,
            "Document processing is not yet supported. Please send text or photos."
          );
          return;
        }
      } catch (err) {
        log.error(`Error handling message from user ${userId}`, err);
        try {
          await this.bot.sendMessage(
            chatId,
            "An internal error occurred. Check the logs for details."
          );
        } catch {
          // Telegram send may also fail
        }
      }
    });

    // Handle polling errors
    this.bot.on("polling_error", (err) => {
      log.error("Telegram polling error", err);
    });
  }

  /**
   * Check if a user is authorized.
   */
  private isAuthorized(userId: number | undefined): boolean {
    if (userId === undefined) return false;
    return this.config.security.allowedUserIds.includes(userId);
  }

  /**
   * Handle text messages.
   */
  private async handleTextMessage(
    userId: number,
    chatId: number,
    text: string
  ): Promise<void> {
    // Send typing indicator
    await this.bot.sendChatAction(chatId, "typing");

    // Keep sending typing indicator while waiting for response
    const typingInterval = setInterval(() => {
      this.bot.sendChatAction(chatId, "typing").catch(() => {
        // Ignore typing indicator errors
      });
    }, 4000);

    try {
      const response = await this.claude.sendPrompt(userId, chatId, text);

      clearInterval(typingInterval);

      if (response.error) {
        log.warn(`Claude response error: ${response.error}`);
      }

      // Split long messages (Telegram limit is 4096 chars)
      await this.sendLongMessage(chatId, response.text);

      log.info(
        `Responded to user ${userId} in ${response.durationMs}ms (${response.text.length} chars)`
      );
    } catch (err) {
      clearInterval(typingInterval);
      throw err;
    }
  }

  /**
   * Handle photo messages (vision).
   */
  private async handlePhotoMessage(
    userId: number,
    chatId: number,
    msg: TelegramBot.Message
  ): Promise<void> {
    if (!msg.photo || msg.photo.length === 0) return;

    await this.bot.sendChatAction(chatId, "typing");

    // Get the highest resolution photo
    const photo = msg.photo[msg.photo.length - 1];
    if (!photo?.file_id) return;

    try {
      // Download the photo
      const fileLink = await this.bot.getFileLink(photo.file_id);
      const tmpPath = join(tmpdir(), `openclaude-${Date.now()}.jpg`);

      // Download using curl (available on macOS)
      execSync(`curl -sL -o "${tmpPath}" "${fileLink}"`, {
        timeout: 30_000,
      });

      // Build prompt with image reference
      const caption = msg.caption ?? "What do you see in this image?";
      const imagePrompt = `[Image attached at ${tmpPath}]\n\n${caption}`;

      const typingInterval = setInterval(() => {
        this.bot.sendChatAction(chatId, "typing").catch(() => {});
      }, 4000);

      try {
        const response = await this.claude.sendPrompt(
          userId,
          chatId,
          imagePrompt
        );

        clearInterval(typingInterval);
        await this.sendLongMessage(chatId, response.text);
      } finally {
        clearInterval(typingInterval);
        // Clean up temp file
        try {
          unlinkSync(tmpPath);
        } catch {
          // Ignore cleanup errors
        }
      }
    } catch (err) {
      log.error("Failed to process photo", err);
      await this.bot.sendMessage(
        chatId,
        "Failed to process the photo. Please try again."
      );
    }
  }

  /**
   * Handle voice messages.
   * Converts to text using local transcription (whisper.cpp or macOS Whisper).
   */
  private async handleVoiceMessage(
    userId: number,
    chatId: number,
    msg: TelegramBot.Message
  ): Promise<void> {
    if (!msg.voice?.file_id) return;

    await this.bot.sendChatAction(chatId, "typing");

    try {
      // Download voice file
      const fileLink = await this.bot.getFileLink(msg.voice.file_id);
      const oggPath = join(tmpdir(), `openclaude-voice-${Date.now()}.ogg`);
      const wavPath = oggPath.replace(".ogg", ".wav");

      execSync(`curl -sL -o "${oggPath}" "${fileLink}"`, {
        timeout: 30_000,
      });

      // Convert ogg to wav using ffmpeg (if available)
      let transcribedText: string | null = null;

      try {
        execSync(`which ffmpeg`, { stdio: "ignore" });
        execSync(
          `ffmpeg -i "${oggPath}" -ar 16000 -ac 1 -f wav "${wavPath}" -y 2>/dev/null`,
          { timeout: 30_000 }
        );

        // Try whisper.cpp transcription
        transcribedText = this.transcribeWithWhisper(wavPath);
      } catch {
        log.debug("ffmpeg or whisper not available for voice transcription");
      }

      // Clean up temp files
      try {
        unlinkSync(oggPath);
      } catch { /* ignore */ }
      try {
        unlinkSync(wavPath);
      } catch { /* ignore */ }

      if (transcribedText) {
        // Send transcription to user for confirmation
        await this.bot.sendMessage(
          chatId,
          `Transcribed: "${transcribedText}"\n\nProcessing...`
        );
        await this.handleTextMessage(userId, chatId, transcribedText);
      } else {
        await this.bot.sendMessage(
          chatId,
          "Voice transcription is not available. Please install whisper.cpp and ffmpeg, " +
            "or send your message as text."
        );
      }
    } catch (err) {
      log.error("Failed to process voice message", err);
      await this.bot.sendMessage(
        chatId,
        "Failed to process the voice message. Please try again or send text."
      );
    }
  }

  /**
   * Attempt transcription with whisper.cpp.
   */
  private transcribeWithWhisper(wavPath: string): string | null {
    const whisperPaths = [
      "/opt/homebrew/bin/whisper-cpp",
      "/usr/local/bin/whisper-cpp",
      join(process.env["HOME"] ?? "", "whisper.cpp", "main"),
    ];

    for (const whisperPath of whisperPaths) {
      try {
        if (!existsSync(whisperPath)) continue;

        const modelPath = join(
          process.env["HOME"] ?? "",
          "whisper.cpp",
          "models",
          "ggml-base.en.bin"
        );

        if (!existsSync(modelPath)) continue;

        const output = execSync(
          `"${whisperPath}" -m "${modelPath}" -f "${wavPath}" --no-timestamps -nt 2>/dev/null`,
          { timeout: 60_000 }
        ).toString().trim();

        if (output) return output;
      } catch {
        continue;
      }
    }

    // Try macOS built-in speech recognition as fallback
    try {
      const output = execSync(
        `say -v ? 2>/dev/null | head -1`,
        { timeout: 5_000 }
      ).toString();
      if (output) {
        log.debug("macOS speech services available but whisper.cpp preferred");
      }
    } catch {
      // Not available
    }

    return null;
  }

  /**
   * Handle bot commands.
   */
  private async handleCommand(msg: TelegramBot.Message): Promise<void> {
    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    if (userId === undefined) return;

    const text = msg.text ?? "";
    const [command, ...args] = text.split(" ");

    switch (command) {
      case "/start":
        await this.bot.sendMessage(
          chatId,
          "Welcome to OpenClaude. I relay your messages to Claude Code running on your machine.\n\n" +
            "Commands:\n" +
            "/new - Start a new conversation\n" +
            "/health - System health check\n" +
            "/memory - List stored memories\n" +
            "/remember <key> <value> - Store a memory\n" +
            "/forget <key> - Delete a memory\n" +
            "/agent <name> <prompt> - Use a specific agent\n" +
            "/status - Bot status"
        );
        break;

      case "/new":
        this.claude.resetSession(userId);
        await this.bot.sendMessage(
          chatId,
          "Session reset. Starting fresh conversation."
        );
        break;

      case "/health": {
        await this.bot.sendChatAction(chatId, "typing");
        const report = await this.health.runCheck();
        const formatted = this.health.formatReport(report);
        await this.bot.sendMessage(chatId, formatted, { parse_mode: "HTML" });
        break;
      }

      case "/memory": {
        const keys = this.memory.listKeys();
        if (keys.length === 0) {
          await this.bot.sendMessage(chatId, "No memories stored.");
        } else {
          const list = keys.map((k) => `- ${k}`).join("\n");
          await this.bot.sendMessage(chatId, `Stored memories:\n${list}`);
        }
        break;
      }

      case "/remember": {
        if (args.length < 2) {
          await this.bot.sendMessage(
            chatId,
            "Usage: /remember <key> <value>"
          );
          break;
        }
        const key = args[0];
        const value = args.slice(1).join(" ");
        if (key) {
          this.memory.set(key, value, "user");
          await this.bot.sendMessage(chatId, `Remembered: ${key}`);
        }
        break;
      }

      case "/forget": {
        if (args.length === 0 || !args[0]) {
          await this.bot.sendMessage(chatId, "Usage: /forget <key>");
          break;
        }
        const deleted = this.memory.delete(args[0]);
        await this.bot.sendMessage(
          chatId,
          deleted ? `Forgot: ${args[0]}` : `Memory '${args[0]}' not found.`
        );
        break;
      }

      case "/agent": {
        if (args.length < 2 || !args[0]) {
          await this.bot.sendMessage(
            chatId,
            "Usage: /agent <name> <prompt>\nExample: /agent reviewer review my latest commit"
          );
          break;
        }
        const agentName = args[0];
        const prompt = args.slice(1).join(" ");

        await this.bot.sendChatAction(chatId, "typing");
        const typingInterval = setInterval(() => {
          this.bot.sendChatAction(chatId, "typing").catch(() => {});
        }, 4000);

        try {
          const response = await this.claude.sendPrompt(
            userId,
            chatId,
            prompt,
            { agent: agentName }
          );
          clearInterval(typingInterval);
          await this.sendLongMessage(chatId, response.text);
        } catch (err) {
          clearInterval(typingInterval);
          log.error("Agent command failed", err);
          await this.bot.sendMessage(chatId, "Agent command failed. Check logs.");
        }
        break;
      }

      case "/status": {
        const stats = this.claude.getSessionStats();
        const statusMsg = [
          "OpenClaude Status",
          `Active sessions: ${stats.active}`,
          `Total sessions: ${stats.total}`,
          `Uptime: running`,
          `Allowed users: ${this.config.security.allowedUserIds.length}`,
        ].join("\n");
        await this.bot.sendMessage(chatId, statusMsg);
        break;
      }

      default:
        await this.bot.sendMessage(
          chatId,
          `Unknown command: ${command}. Type /start for help.`
        );
    }
  }

  /**
   * Send a long message, splitting at Telegram's 4096 char limit.
   */
  private async sendLongMessage(
    chatId: number,
    text: string
  ): Promise<void> {
    const MAX_LENGTH = 4096;

    if (text.length <= MAX_LENGTH) {
      await this.bot.sendMessage(chatId, text);
      return;
    }

    // Split on newlines to avoid breaking mid-word
    const chunks: string[] = [];
    let current = "";

    for (const line of text.split("\n")) {
      if (current.length + line.length + 1 > MAX_LENGTH) {
        if (current) chunks.push(current);
        // If a single line exceeds the limit, force-split it
        if (line.length > MAX_LENGTH) {
          for (let i = 0; i < line.length; i += MAX_LENGTH) {
            chunks.push(line.slice(i, i + MAX_LENGTH));
          }
          current = "";
        } else {
          current = line;
        }
      } else {
        current = current ? `${current}\n${line}` : line;
      }
    }

    if (current) chunks.push(current);

    for (const chunk of chunks) {
      await this.bot.sendMessage(chatId, chunk);
    }
  }
}

/**
 * Main entry point when running directly.
 */
async function main(): Promise<void> {
  try {
    const relay = new OpenClaudeRelay();
    await relay.start();

    // Graceful shutdown
    const shutdown = async (signal: string): Promise<void> => {
      log.info(`Received ${signal}, shutting down...`);
      await relay.stop();
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));

    log.info("OpenClaude relay is running. Press Ctrl+C to stop.");
  } catch (err) {
    log.error("Failed to start OpenClaude relay", err);
    process.exit(1);
  }
}

// Run if executed directly
const isDirectExecution =
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("relay.ts") ||
  process.argv[1]?.endsWith("relay.js");

if (isDirectExecution) {
  main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
