/**
 * Cron-like task scheduler for OpenClaude.
 * Runs scheduled Claude prompts and sends results to Telegram.
 */

import cron from "node-cron";
import TelegramBot from "node-telegram-bot-api";
import type { OpenClaudeConfig, ScheduledTask } from "./types.js";
import { ClaudeBridge } from "./claude-bridge.js";
import { log } from "./logger.js";

interface ActiveJob {
  task: ScheduledTask;
  cronJob: cron.ScheduledTask;
}

export class Scheduler {
  private readonly config: OpenClaudeConfig;
  private readonly claude: ClaudeBridge;
  private readonly bot: TelegramBot;
  private readonly jobs: ActiveJob[] = [];
  private isRunning = false;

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
   * Start all scheduled tasks.
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    const tasks = this.config.scheduler.tasks.filter((t) => t.enabled);

    if (tasks.length === 0) {
      log.info("No scheduled tasks configured");
      return;
    }

    for (const task of tasks) {
      if (!cron.validate(task.cron)) {
        log.error(`Invalid cron expression for task '${task.name}': ${task.cron}`);
        continue;
      }

      const cronJob = cron.schedule(task.cron, () => {
        void this.executeTask(task);
      });

      this.jobs.push({ task, cronJob });
      log.info(`Scheduled task '${task.name}' with cron: ${task.cron}`);
    }

    log.info(`Scheduler started with ${this.jobs.length} task(s)`);
  }

  /**
   * Stop all scheduled tasks.
   */
  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;

    for (const job of this.jobs) {
      job.cronJob.stop();
    }

    this.jobs.length = 0;
    log.info("Scheduler stopped");
  }

  /**
   * Execute a scheduled task.
   */
  private async executeTask(task: ScheduledTask): Promise<void> {
    // Check quiet hours
    if (this.isQuietHours()) {
      log.debug(`Skipping task '${task.name}' during quiet hours`);
      return;
    }

    log.info(`Executing scheduled task: ${task.name}`);

    try {
      // Use the first allowed user as the recipient
      const primaryUserId = this.config.security.allowedUserIds[0];
      if (primaryUserId === undefined) {
        log.error("No allowed users configured for scheduled task output");
        return;
      }

      const response = await this.claude.sendPrompt(
        primaryUserId,
        primaryUserId,
        task.prompt,
        task.agent ? { agent: task.agent } : undefined
      );

      // Send result to all allowed users
      for (const userId of this.config.security.allowedUserIds) {
        try {
          const header = `[Scheduled: ${task.name}]\n\n`;
          await this.sendLongMessage(userId, header + response.text);
        } catch (err) {
          log.error(`Failed to send scheduled task result to user ${userId}`, err);
        }
      }

      log.info(
        `Scheduled task '${task.name}' completed in ${response.durationMs}ms`
      );
    } catch (err) {
      log.error(`Scheduled task '${task.name}' failed`, err);

      // Notify about failure
      for (const userId of this.config.security.allowedUserIds) {
        try {
          await this.bot.sendMessage(
            userId,
            `Scheduled task '${task.name}' failed: ${err instanceof Error ? err.message : String(err)}`
          );
        } catch {
          // Ignore notification failures
        }
      }
    }
  }

  /**
   * Check if current time is within quiet hours.
   */
  private isQuietHours(): boolean {
    const quietHours = this.config.security.quietHours;
    if (!quietHours) return false;

    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    const [startH, startM] = quietHours.start.split(":").map(Number);
    const [endH, endM] = quietHours.end.split(":").map(Number);

    if (startH === undefined || startM === undefined || endH === undefined || endM === undefined) {
      return false;
    }

    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    if (startMinutes <= endMinutes) {
      // Same day range (e.g., 09:00-17:00)
      return currentMinutes >= startMinutes && currentMinutes < endMinutes;
    } else {
      // Overnight range (e.g., 23:00-07:00)
      return currentMinutes >= startMinutes || currentMinutes < endMinutes;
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

    const chunks: string[] = [];
    let current = "";

    for (const line of text.split("\n")) {
      if (current.length + line.length + 1 > MAX_LENGTH) {
        if (current) chunks.push(current);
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
