/**
 * Configuration loader for OpenClaude.
 * Reads from config.yaml, .env, and environment variables.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { parse as parseYaml } from "yaml";
import type { OpenClaudeConfig, QuietHours, ScheduledTask } from "./types.js";

const DEFAULT_DATA_DIR = join(homedir(), ".openclaude");

function loadEnvFile(envPath: string): void {
  if (!existsSync(envPath)) return;

  const content = readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    // Don't override existing env vars
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function parseQuietHours(raw: string | undefined): QuietHours | null {
  if (!raw) return null;
  const match = raw.match(/^(\d{2}:\d{2})-(\d{2}:\d{2})$/);
  if (!match?.[1] || !match[2]) return null;
  return { start: match[1], end: match[2] };
}

function parseAllowedUsers(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map((s) => {
      const n = parseInt(s, 10);
      if (isNaN(n)) throw new Error(`Invalid user ID: ${s}`);
      return n;
    });
}

interface YamlConfig {
  telegram?: {
    bot_token?: string;
    allowed_user_ids?: number[];
  };
  claude?: {
    cli_path?: string;
    model?: string;
    max_concurrent_sessions?: number;
    session_timeout_minutes?: number;
    default_args?: string[];
  };
  security?: {
    quiet_hours?: string;
  };
  scheduler?: {
    tasks?: Array<{
      name?: string;
      cron?: string;
      prompt?: string;
      agent?: string;
      enabled?: boolean;
    }>;
  };
  health?: {
    check_interval_minutes?: number;
    report_cron?: string;
  };
  logging?: {
    level?: string;
    max_files?: number;
    max_size_mb?: number;
  };
  paths?: {
    data_dir?: string;
  };
}

function loadYamlConfig(projectRoot: string): YamlConfig {
  const configPath = join(projectRoot, "config", "config.yaml");
  if (!existsSync(configPath)) return {};

  const content = readFileSync(configPath, "utf-8");
  const parsed: unknown = parseYaml(content);
  if (parsed === null || typeof parsed !== "object") return {};
  return parsed as YamlConfig;
}

function resolveClaudeCliPath(): string {
  const envPath = process.env["CLAUDE_CLI_PATH"];
  if (envPath) return envPath;

  // Common locations
  const candidates = [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    join(homedir(), ".claude", "bin", "claude"),
    join(homedir(), ".local", "bin", "claude"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  // Fall back to just "claude" and hope it's on PATH
  return "claude";
}

function isValidLogLevel(
  level: string
): level is "debug" | "info" | "warn" | "error" {
  return ["debug", "info", "warn", "error"].includes(level);
}

export function loadConfig(projectRoot?: string): OpenClaudeConfig {
  const root = projectRoot ?? resolve(import.meta.dirname, "..");

  // Load .env file first
  loadEnvFile(join(root, ".env"));

  // Load YAML config
  const yaml = loadYamlConfig(root);

  // Resolve data directory
  const dataDir = resolve(
    yaml.paths?.data_dir ?? process.env["DATA_DIR"] ?? DEFAULT_DATA_DIR
  );

  // Build allowed users list (merge env + yaml, deduplicate)
  const envUsers = parseAllowedUsers(process.env["ALLOWED_USER_IDS"]);
  const yamlUsers = yaml.telegram?.allowed_user_ids ?? [];
  const allowedUserIds = [...new Set([...envUsers, ...yamlUsers])];

  // Bot token
  const botToken =
    process.env["TELEGRAM_BOT_TOKEN"] ??
    yaml.telegram?.bot_token ??
    "";

  if (botToken === "" || botToken === "your-bot-token-here") {
    throw new Error(
      "TELEGRAM_BOT_TOKEN is not set. Run 'npm run setup' or add it to .env"
    );
  }

  if (allowedUserIds.length === 0) {
    throw new Error(
      "No allowed user IDs configured. Set ALLOWED_USER_IDS in .env or config.yaml"
    );
  }

  // Log level
  const rawLogLevel =
    process.env["LOG_LEVEL"] ?? yaml.logging?.level ?? "info";
  const logLevel = isValidLogLevel(rawLogLevel) ? rawLogLevel : "info";

  // Scheduled tasks
  const scheduledTasks: ScheduledTask[] = (yaml.scheduler?.tasks ?? []).map(
    (t) => ({
      name: t.name ?? "unnamed",
      cron: t.cron ?? "0 9 * * *",
      prompt: t.prompt ?? "",
      agent: t.agent ?? null,
      enabled: t.enabled !== false,
    })
  );

  // Quiet hours
  const quietHours = parseQuietHours(
    process.env["QUIET_HOURS"] ?? yaml.security?.quiet_hours
  );

  const maxConcurrentRaw =
    process.env["MAX_CONCURRENT_SESSIONS"] ??
    (yaml.claude?.max_concurrent_sessions !== undefined
      ? String(yaml.claude.max_concurrent_sessions)
      : "3");
  const maxConcurrent = parseInt(maxConcurrentRaw, 10);

  const sessionTimeoutRaw =
    process.env["SESSION_TIMEOUT_MINUTES"] ??
    (yaml.claude?.session_timeout_minutes !== undefined
      ? String(yaml.claude.session_timeout_minutes)
      : "30");
  const sessionTimeout = parseInt(sessionTimeoutRaw, 10);

  return {
    telegram: {
      botToken,
      allowedUserIds,
    },
    claude: {
      cliPath: resolveClaudeCliPath(),
      model: process.env["CLAUDE_MODEL"] ?? yaml.claude?.model ?? null,
      maxConcurrentSessions: isNaN(maxConcurrent) ? 3 : maxConcurrent,
      sessionTimeoutMinutes: isNaN(sessionTimeout) ? 30 : sessionTimeout,
      defaultArgs: yaml.claude?.default_args ?? [],
    },
    security: {
      allowedUserIds,
      quietHours,
    },
    scheduler: {
      tasks: scheduledTasks,
    },
    health: {
      checkIntervalMinutes: yaml.health?.check_interval_minutes ?? 60,
      reportCron: yaml.health?.report_cron ?? null,
    },
    logging: {
      level: logLevel,
      directory: join(dataDir, "logs"),
      maxFiles: yaml.logging?.max_files ?? 10,
      maxSizeMb: yaml.logging?.max_size_mb ?? 50,
    },
    paths: {
      dataDir,
      memoryDir: join(dataDir, "memory"),
      logsDir: join(dataDir, "logs"),
      sessionsDir: join(dataDir, "sessions"),
    },
  };
}
