/**
 * Claude CLI bridge.
 * Spawns the `claude` CLI process and manages sessions.
 * Uses print mode (-p) for single-shot prompts and
 * session continuation (--resume) for multi-turn conversations.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { OpenClaudeConfig, ClaudeResponse, Session } from "./types.js";
import { log } from "./logger.js";
import { MemoryManager } from "./memory.js";

const RESPONSE_TIMEOUT_MS = 300_000; // 5 minutes max

export class ClaudeBridge {
  private readonly config: OpenClaudeConfig;
  private readonly memory: MemoryManager;
  private readonly sessions: Map<number, Session> = new Map();
  private activeProcesses = 0;

  constructor(config: OpenClaudeConfig, memory: MemoryManager) {
    this.config = config;
    this.memory = memory;
  }

  /**
   * Check if the Claude CLI is available.
   */
  async isAvailable(): Promise<boolean> {
    return new Promise((resolve) => {
      const proc = spawn(this.config.claude.cliPath, ["--version"], {
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let output = "";
      proc.stdout.on("data", (data: Buffer) => {
        output += data.toString();
      });

      proc.on("close", (code) => {
        resolve(code === 0 && output.includes("Claude Code"));
      });

      proc.on("error", () => {
        resolve(false);
      });
    });
  }

  /**
   * Send a prompt to Claude and get a response.
   * Uses session continuation for multi-turn conversations.
   */
  async sendPrompt(
    userId: number,
    chatId: number,
    prompt: string,
    options?: {
      agent?: string;
      imageBase64?: string;
      imageMimeType?: string;
    }
  ): Promise<ClaudeResponse> {
    if (this.activeProcesses >= this.config.claude.maxConcurrentSessions) {
      return {
        text: "Too many concurrent sessions. Please wait and try again.",
        sessionId: null,
        durationMs: 0,
        error: "max_concurrent_sessions",
      };
    }

    const startTime = Date.now();
    const session = this.getOrCreateSession(userId, chatId);

    // Build the prompt with memory context
    const memoryContext = this.memory.buildContext(prompt);
    const fullPrompt = memoryContext ? `${memoryContext}\n${prompt}` : prompt;

    try {
      this.activeProcesses++;
      const result = await this.executeClaudeCli(
        fullPrompt,
        session,
        options
      );

      session.lastActivity = Date.now();
      session.messageCount++;

      return {
        text: result.text,
        sessionId: result.sessionId,
        durationMs: Date.now() - startTime,
        error: null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(`Claude CLI error for user ${userId}`, err);
      return {
        text: `Error communicating with Claude: ${message}`,
        sessionId: null,
        durationMs: Date.now() - startTime,
        error: message,
      };
    } finally {
      this.activeProcesses--;
    }
  }

  /**
   * Execute the Claude CLI with the given prompt.
   */
  private async executeClaudeCli(
    prompt: string,
    session: Session,
    options?: {
      agent?: string;
      imageBase64?: string;
      imageMimeType?: string;
    }
  ): Promise<{ text: string; sessionId: string | null }> {
    return new Promise((resolve, reject) => {
      const args = this.buildArgs(session, options);

      log.debug(
        `Spawning claude CLI: ${this.config.claude.cliPath} ${args.join(" ")}`
      );

      const proc = spawn(this.config.claude.cliPath, args, {
        timeout: RESPONSE_TIMEOUT_MS,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          // Ensure non-interactive mode
          TERM: "dumb",
        },
      });

      let stdout = "";
      let stderr = "";

      proc.stdout.on("data", (data: Buffer) => {
        stdout += data.toString();
      });

      proc.stderr.on("data", (data: Buffer) => {
        stderr += data.toString();
      });

      // Send the prompt via stdin
      proc.stdin.write(prompt);
      proc.stdin.end();

      const timeout = setTimeout(() => {
        proc.kill("SIGTERM");
        reject(new Error("Claude CLI timed out after 5 minutes"));
      }, RESPONSE_TIMEOUT_MS);

      proc.on("close", (code) => {
        clearTimeout(timeout);

        if (code !== 0) {
          const errorMsg = stderr.trim() || `Claude CLI exited with code ${code}`;
          log.warn(`Claude CLI exited with code ${code}: ${errorMsg}`);
          // Still return output if any was produced
          if (stdout.trim()) {
            resolve({ text: stdout.trim(), sessionId: this.extractSessionId(stderr) });
          } else {
            reject(new Error(errorMsg));
          }
          return;
        }

        // Try to extract session ID from stderr (claude logs session info there)
        const sessionId = this.extractSessionId(stderr);
        if (sessionId) {
          session.claudeSessionId = sessionId;
        }

        resolve({
          text: stdout.trim(),
          sessionId,
        });
      });

      proc.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  }

  /**
   * Build CLI arguments for the claude command.
   */
  private buildArgs(
    session: Session,
    options?: {
      agent?: string;
      imageBase64?: string;
      imageMimeType?: string;
    }
  ): string[] {
    const args: string[] = [
      "-p", // Print mode (non-interactive, reads from stdin)
      "--output-format",
      "text",
    ];

    // Add model if configured
    if (this.config.claude.model) {
      args.push("--model", this.config.claude.model);
    }

    // Resume session if we have one
    if (session.claudeSessionId) {
      args.push("--resume", session.claudeSessionId);
    }

    // Add agent if specified
    if (options?.agent) {
      args.push("--agent", options.agent);
    }

    // Add default args from config
    args.push(...this.config.claude.defaultArgs);

    return args;
  }

  /**
   * Extract session ID from Claude CLI stderr output.
   */
  private extractSessionId(stderr: string): string | null {
    // Claude CLI outputs session info in various formats
    const patterns = [
      /session[_\s]?id[:\s]+([a-f0-9-]+)/i,
      /resuming session ([a-f0-9-]+)/i,
      /session: ([a-f0-9-]+)/i,
    ];

    for (const pattern of patterns) {
      const match = stderr.match(pattern);
      if (match?.[1]) return match[1];
    }

    return null;
  }

  /**
   * Get or create a session for the given user.
   */
  private getOrCreateSession(userId: number, chatId: number): Session {
    const existing = this.sessions.get(userId);

    if (existing) {
      // Check if session has timed out
      const elapsedMs = Date.now() - existing.lastActivity;
      const timeoutMs = this.config.claude.sessionTimeoutMinutes * 60 * 1000;

      if (elapsedMs < timeoutMs) {
        return existing;
      }

      // Session timed out, create new one
      log.info(`Session timed out for user ${userId}, creating new session`);
    }

    const session: Session = {
      id: `${userId}-${Date.now()}`,
      userId,
      chatId,
      claudeSessionId: null,
      lastActivity: Date.now(),
      messageCount: 0,
      isActive: true,
    };

    this.sessions.set(userId, session);
    return session;
  }

  /**
   * Reset session for a user (start fresh conversation).
   */
  resetSession(userId: number): void {
    this.sessions.delete(userId);
    log.info(`Session reset for user ${userId}`);
  }

  /**
   * Get session stats.
   */
  getSessionStats(): { active: number; total: number; oldestActiveMinutes: number | null } {
    const now = Date.now();
    const timeoutMs = this.config.claude.sessionTimeoutMinutes * 60 * 1000;
    let active = 0;
    let oldestActive: number | null = null;

    for (const session of this.sessions.values()) {
      const elapsed = now - session.lastActivity;
      if (elapsed < timeoutMs) {
        active++;
        const minutes = Math.floor(elapsed / 60_000);
        if (oldestActive === null || minutes > oldestActive) {
          oldestActive = minutes;
        }
      }
    }

    return {
      active,
      total: this.sessions.size,
      oldestActiveMinutes: oldestActive,
    };
  }

  /**
   * Clean up expired sessions.
   */
  cleanupSessions(): number {
    const now = Date.now();
    const timeoutMs = this.config.claude.sessionTimeoutMinutes * 60 * 1000;
    let cleaned = 0;

    for (const [userId, session] of this.sessions.entries()) {
      if (now - session.lastActivity > timeoutMs) {
        this.sessions.delete(userId);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      log.info(`Cleaned up ${cleaned} expired sessions`);
    }

    return cleaned;
  }
}
