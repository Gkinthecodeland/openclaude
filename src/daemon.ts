/**
 * Daemon manager for OpenClaude.
 * Starts the relay as a background process with auto-restart on crash.
 * Supports start, stop, restart, and status commands.
 */

import { spawn, execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import type { DaemonStatus } from "./types.js";

const DATA_DIR = join(homedir(), ".openclaude");
const PID_FILE = join(DATA_DIR, "openclaude.pid");
const LOG_DIR = join(DATA_DIR, "logs");

function ensureDirectories(): void {
  for (const dir of [DATA_DIR, LOG_DIR]) {
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }
}

function readPid(): number | null {
  if (!existsSync(PID_FILE)) return null;
  try {
    const content = readFileSync(PID_FILE, "utf-8").trim();
    const pid = parseInt(content, 10);
    return isNaN(pid) ? null : pid;
  } catch {
    return null;
  }
}

function writePid(pid: number): void {
  writeFileSync(PID_FILE, pid.toString(), "utf-8");
}

function removePid(): void {
  if (existsSync(PID_FILE)) {
    try {
      unlinkSync(PID_FILE);
    } catch {
      // Ignore
    }
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function getStatus(): DaemonStatus {
  const pid = readPid();

  if (pid === null) {
    return { running: false, pid: null, uptime: null, startedAt: null };
  }

  if (!isProcessRunning(pid)) {
    removePid();
    return { running: false, pid: null, uptime: null, startedAt: null };
  }

  // Try to get process start time
  let startedAt: string | null = null;
  let uptimeSeconds: number | null = null;

  try {
    const output = execSync(`ps -p ${pid} -o lstart=`, {
      timeout: 5_000,
    }).toString().trim();

    if (output) {
      const startDate = new Date(output);
      startedAt = startDate.toISOString();
      uptimeSeconds = Math.floor((Date.now() - startDate.getTime()) / 1000);
    }
  } catch {
    // Ignore
  }

  return {
    running: true,
    pid,
    uptime: uptimeSeconds,
    startedAt,
  };
}

function startDaemon(): void {
  ensureDirectories();

  const status = getStatus();
  if (status.running) {
    console.log(`OpenClaude is already running (PID: ${status.pid})`);
    return;
  }

  const projectRoot = resolve(import.meta.dirname, "..");
  const entryPoint = join(projectRoot, "dist", "relay.js");

  if (!existsSync(entryPoint)) {
    console.error(
      "Build not found. Run 'npm run build' first."
    );
    process.exit(1);
  }

  const outLog = join(LOG_DIR, "daemon.out.log");
  const errLog = join(LOG_DIR, "daemon.err.log");

  // Spawn detached process
  const child = spawn("node", [entryPoint], {
    cwd: projectRoot,
    detached: true,
    stdio: [
      "ignore",
      // Append to log files
      (() => {
        const { openSync } = require("node:fs") as typeof import("node:fs");
        return openSync(outLog, "a");
      })(),
      (() => {
        const { openSync } = require("node:fs") as typeof import("node:fs");
        return openSync(errLog, "a");
      })(),
    ],
    env: {
      ...process.env,
      NODE_ENV: "production",
    },
  });

  if (child.pid === undefined) {
    console.error("Failed to start daemon: no PID returned");
    process.exit(1);
  }

  writePid(child.pid);
  child.unref();

  console.log(`OpenClaude started (PID: ${child.pid})`);
  console.log(`Logs: ${LOG_DIR}`);
}

function stopDaemon(): void {
  const status = getStatus();

  if (!status.running || status.pid === null) {
    console.log("OpenClaude is not running");
    removePid();
    return;
  }

  console.log(`Stopping OpenClaude (PID: ${status.pid})...`);

  try {
    // Send SIGTERM for graceful shutdown
    process.kill(status.pid, "SIGTERM");

    // Wait up to 10 seconds for process to exit
    let waited = 0;
    while (waited < 10_000 && isProcessRunning(status.pid)) {
      execSync("sleep 0.5");
      waited += 500;
    }

    if (isProcessRunning(status.pid)) {
      console.log("Process did not stop gracefully, sending SIGKILL...");
      process.kill(status.pid, "SIGKILL");
    }

    removePid();
    console.log("OpenClaude stopped");
  } catch (err) {
    console.error(
      `Failed to stop: ${err instanceof Error ? err.message : String(err)}`
    );
    removePid();
  }
}

function restartDaemon(): void {
  console.log("Restarting OpenClaude...");
  stopDaemon();
  startDaemon();
}

function printStatus(): void {
  const status = getStatus();

  if (!status.running) {
    console.log("OpenClaude is not running");
    return;
  }

  console.log(`OpenClaude is running`);
  console.log(`  PID: ${status.pid}`);

  if (status.uptime !== null) {
    const hours = Math.floor(status.uptime / 3600);
    const minutes = Math.floor((status.uptime % 3600) / 60);
    console.log(`  Uptime: ${hours}h ${minutes}m`);
  }

  if (status.startedAt) {
    console.log(`  Started: ${status.startedAt}`);
  }

  console.log(`  Logs: ${LOG_DIR}`);
}

/**
 * Main entry point for daemon management.
 */
function main(): void {
  const command = process.argv[2];

  switch (command) {
    case "start":
      startDaemon();
      break;
    case "stop":
      stopDaemon();
      break;
    case "restart":
      restartDaemon();
      break;
    case "status":
      printStatus();
      break;
    default:
      console.log("Usage: openclaude-daemon <start|stop|restart|status>");
      console.log("");
      console.log("Commands:");
      console.log("  start    Start the OpenClaude relay daemon");
      console.log("  stop     Stop the running daemon");
      console.log("  restart  Restart the daemon");
      console.log("  status   Show daemon status");
      process.exit(command ? 1 : 0);
  }
}

const isDirectExecution =
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("daemon.ts") ||
  process.argv[1]?.endsWith("daemon.js");

if (isDirectExecution) {
  main();
}

export { startDaemon, stopDaemon, restartDaemon, getStatus };
