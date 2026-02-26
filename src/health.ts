/**
 * Health check module for OpenClaude.
 * Monitors Claude CLI, Telegram connectivity, and system resources.
 */

import { execSync } from "node:child_process";
import { hostname, totalmem, freemem, uptime, loadavg, platform } from "node:os";
import TelegramBot from "node-telegram-bot-api";
import type {
  OpenClaudeConfig,
  HealthReport,
  HealthStatus,
  SystemStats,
} from "./types.js";
import { ClaudeBridge } from "./claude-bridge.js";
import { log } from "./logger.js";

export class HealthChecker {
  private readonly config: OpenClaudeConfig;
  private readonly claude: ClaudeBridge;
  private readonly bot: TelegramBot;

  constructor(
    config: OpenClaudeConfig,
    claude: ClaudeBridge,
    bot: TelegramBot
  ) {
    this.config = config;
    this.claude = claude;
    this.bot = bot;
  }

  /**
   * Run a complete health check.
   */
  async runCheck(): Promise<HealthReport> {
    const [claudeStatus, telegramStatus, systemStats] = await Promise.all([
      this.checkClaudeCli(),
      this.checkTelegramBot(),
      this.getSystemStats(),
    ]);

    const sessionStats = this.claude.getSessionStats();

    return {
      timestamp: new Date().toISOString(),
      claudeCli: claudeStatus,
      telegramBot: telegramStatus,
      system: systemStats,
      sessions: sessionStats,
    };
  }

  /**
   * Check Claude CLI availability.
   */
  private async checkClaudeCli(): Promise<HealthStatus> {
    const start = Date.now();
    try {
      const available = await this.claude.isAvailable();
      return {
        ok: available,
        message: available ? "Claude CLI is available" : "Claude CLI not found",
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        message: `Claude CLI check failed: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - start,
      };
    }
  }

  /**
   * Check Telegram bot connectivity.
   */
  private async checkTelegramBot(): Promise<HealthStatus> {
    const start = Date.now();
    try {
      const me = await this.bot.getMe();
      return {
        ok: true,
        message: `Bot @${me.username} is connected`,
        latencyMs: Date.now() - start,
      };
    } catch (err) {
      return {
        ok: false,
        message: `Telegram check failed: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - start,
      };
    }
  }

  /**
   * Get system statistics.
   */
  private async getSystemStats(): Promise<SystemStats> {
    const totalMemGb = totalmem() / (1024 * 1024 * 1024);
    const freeMemGb = freemem() / (1024 * 1024 * 1024);
    const usedPercent = ((totalMemGb - freeMemGb) / totalMemGb) * 100;

    let diskUsedPercent = 0;
    try {
      const dfOutput = execSync("df -h / | tail -1", {
        timeout: 5_000,
      }).toString();
      const match = dfOutput.match(/(\d+)%/);
      if (match?.[1]) {
        diskUsedPercent = parseInt(match[1], 10);
      }
    } catch {
      // Ignore disk check failures
    }

    return {
      platform: platform(),
      hostname: hostname(),
      uptime: uptime(),
      memoryUsedPercent: Math.round(usedPercent * 10) / 10,
      memoryTotalGb: Math.round(totalMemGb * 10) / 10,
      diskUsedPercent,
      loadAverage: loadavg(),
    };
  }

  /**
   * Format a health report for Telegram.
   */
  formatReport(report: HealthReport): string {
    const claudeIcon = report.claudeCli.ok ? "OK" : "FAIL";
    const telegramIcon = report.telegramBot.ok ? "OK" : "FAIL";

    const uptimeHours = Math.floor(report.system.uptime / 3600);
    const uptimeMinutes = Math.floor((report.system.uptime % 3600) / 60);

    const lines = [
      "<b>OpenClaude Health Report</b>",
      "",
      `<b>Claude CLI:</b> [${claudeIcon}] ${report.claudeCli.message}`,
      report.claudeCli.latencyMs !== null
        ? `  Latency: ${report.claudeCli.latencyMs}ms`
        : "",
      "",
      `<b>Telegram:</b> [${telegramIcon}] ${report.telegramBot.message}`,
      report.telegramBot.latencyMs !== null
        ? `  Latency: ${report.telegramBot.latencyMs}ms`
        : "",
      "",
      "<b>System:</b>",
      `  Host: ${report.system.hostname} (${report.system.platform})`,
      `  Uptime: ${uptimeHours}h ${uptimeMinutes}m`,
      `  Memory: ${report.system.memoryUsedPercent}% of ${report.system.memoryTotalGb}GB`,
      `  Disk: ${report.system.diskUsedPercent}% used`,
      `  Load: ${report.system.loadAverage.map((l) => l.toFixed(2)).join(", ")}`,
      "",
      "<b>Sessions:</b>",
      `  Active: ${report.sessions.active}`,
      `  Total: ${report.sessions.total}`,
      report.sessions.oldestActiveMinutes !== null
        ? `  Oldest: ${report.sessions.oldestActiveMinutes}m`
        : "",
      "",
      `<i>${report.timestamp}</i>`,
    ];

    return lines.filter((l) => l !== "").join("\n");
  }
}

/**
 * Standalone health check runner.
 * Used when running `npm run health` directly.
 */
async function main(): Promise<void> {
  const { loadConfig } = await import("./config.js");
  const { initLogger } = await import("./logger.js");
  const { MemoryManager } = await import("./memory.js");

  try {
    const config = loadConfig();
    initLogger(config);

    const memory = new MemoryManager(config);
    const claude = new ClaudeBridge(config, memory);
    const bot = new TelegramBot(config.telegram.botToken, { polling: false });
    const health = new HealthChecker(config, claude, bot);

    const report = await health.runCheck();

    console.log("\n=== OpenClaude Health Check ===\n");
    console.log(`Timestamp: ${report.timestamp}`);
    console.log(
      `Claude CLI: ${report.claudeCli.ok ? "OK" : "FAIL"} - ${report.claudeCli.message}`
    );
    console.log(
      `Telegram: ${report.telegramBot.ok ? "OK" : "FAIL"} - ${report.telegramBot.message}`
    );
    console.log(`System: ${report.system.hostname} (${report.system.platform})`);
    console.log(
      `Memory: ${report.system.memoryUsedPercent}% of ${report.system.memoryTotalGb}GB`
    );
    console.log(`Disk: ${report.system.diskUsedPercent}% used`);
    console.log(
      `Load: ${report.system.loadAverage.map((l) => l.toFixed(2)).join(", ")}`
    );
    console.log(`Sessions: ${report.sessions.active} active / ${report.sessions.total} total`);
    console.log("");

    const allOk = report.claudeCli.ok && report.telegramBot.ok;
    process.exit(allOk ? 0 : 1);
  } catch (err) {
    console.error("Health check failed:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

const isDirectExecution =
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("health.ts") ||
  process.argv[1]?.endsWith("health.js");

if (isDirectExecution) {
  main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
