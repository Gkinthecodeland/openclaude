/**
 * Logging module for OpenClaude.
 * Writes to both console and rotating log files.
 */

import { createLogger, format, transports } from "winston";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { OpenClaudeConfig } from "./types.js";

let loggerInstance: ReturnType<typeof createLogger> | null = null;

export function initLogger(config: OpenClaudeConfig): void {
  const logDir = config.logging.directory;

  if (!existsSync(logDir)) {
    mkdirSync(logDir, { recursive: true });
  }

  const logFormat = format.combine(
    format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
    format.errors({ stack: true }),
    format.printf(({ timestamp, level, message, stack }) => {
      const ts = typeof timestamp === "string" ? timestamp : new Date().toISOString();
      const msg = typeof message === "string" ? message : String(message);
      const base = `${ts} [${level.toUpperCase()}] ${msg}`;
      return stack ? `${base}\n${String(stack)}` : base;
    })
  );

  const consoleFormat = format.combine(
    format.colorize(),
    format.timestamp({ format: "HH:mm:ss" }),
    format.printf(({ timestamp, level, message }) => {
      const ts = typeof timestamp === "string" ? timestamp : new Date().toISOString();
      const msg = typeof message === "string" ? message : String(message);
      return `${ts} ${level} ${msg}`;
    })
  );

  loggerInstance = createLogger({
    level: config.logging.level,
    format: logFormat,
    transports: [
      new transports.Console({ format: consoleFormat }),
      new transports.File({
        filename: join(logDir, "openclaude.log"),
        maxsize: config.logging.maxSizeMb * 1024 * 1024,
        maxFiles: config.logging.maxFiles,
        tailable: true,
      }),
      new transports.File({
        filename: join(logDir, "error.log"),
        level: "error",
        maxsize: config.logging.maxSizeMb * 1024 * 1024,
        maxFiles: config.logging.maxFiles,
        tailable: true,
      }),
    ],
  });
}

function getLogger(): ReturnType<typeof createLogger> {
  if (!loggerInstance) {
    // Fallback logger for pre-init usage
    loggerInstance = createLogger({
      level: "info",
      format: format.combine(
        format.colorize(),
        format.timestamp({ format: "HH:mm:ss" }),
        format.printf(({ timestamp, level, message }) => {
          const ts = typeof timestamp === "string" ? timestamp : "";
          const msg = typeof message === "string" ? message : String(message);
          return `${ts} ${level} ${msg}`;
        })
      ),
      transports: [new transports.Console()],
    });
  }
  return loggerInstance;
}

export const log = {
  debug(message: string): void {
    getLogger().debug(message);
  },
  info(message: string): void {
    getLogger().info(message);
  },
  warn(message: string): void {
    getLogger().warn(message);
  },
  error(message: string, error?: unknown): void {
    if (error instanceof Error) {
      getLogger().error(`${message}: ${error.message}`, { stack: error.stack });
    } else if (error !== undefined) {
      getLogger().error(`${message}: ${String(error)}`);
    } else {
      getLogger().error(message);
    }
  },
};
