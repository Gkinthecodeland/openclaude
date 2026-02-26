import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Test config loading by simulating file structures
describe("Config", () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(tmpdir(), `openclaude-config-test-${Date.now()}`);
    mkdirSync(join(testDir, "config"), { recursive: true });
  });

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
    // Clean up env vars
    delete process.env["TELEGRAM_BOT_TOKEN"];
    delete process.env["ALLOWED_USER_IDS"];
    delete process.env["CLAUDE_CLI_PATH"];
    delete process.env["CLAUDE_MODEL"];
    delete process.env["LOG_LEVEL"];
    delete process.env["MAX_CONCURRENT_SESSIONS"];
    delete process.env["SESSION_TIMEOUT_MINUTES"];
    delete process.env["QUIET_HOURS"];
    delete process.env["DATA_DIR"];
  });

  it("should throw when bot token is missing", async () => {
    process.env["TELEGRAM_BOT_TOKEN"] = "";
    process.env["ALLOWED_USER_IDS"] = "123";

    const { loadConfig } = await import("../config.js");

    expect(() => loadConfig(testDir)).toThrow("TELEGRAM_BOT_TOKEN");
  });

  it("should throw when no allowed users configured", async () => {
    process.env["TELEGRAM_BOT_TOKEN"] = "test-token-123";
    process.env["ALLOWED_USER_IDS"] = "";

    const { loadConfig } = await import("../config.js");

    expect(() => loadConfig(testDir)).toThrow("allowed user IDs");
  });

  it("should parse allowed user IDs from env", async () => {
    process.env["TELEGRAM_BOT_TOKEN"] = "test-token-123";
    process.env["ALLOWED_USER_IDS"] = "111,222,333";

    const { loadConfig } = await import("../config.js");
    const config = loadConfig(testDir);

    expect(config.telegram.allowedUserIds).toEqual([111, 222, 333]);
  });

  it("should use default values for optional config", async () => {
    process.env["TELEGRAM_BOT_TOKEN"] = "test-token-123";
    process.env["ALLOWED_USER_IDS"] = "123";

    const { loadConfig } = await import("../config.js");
    const config = loadConfig(testDir);

    expect(config.claude.maxConcurrentSessions).toBe(3);
    expect(config.claude.sessionTimeoutMinutes).toBe(30);
    expect(config.logging.level).toBe("info");
  });

  it("should load YAML config file", async () => {
    process.env["TELEGRAM_BOT_TOKEN"] = "test-token-123";
    process.env["ALLOWED_USER_IDS"] = "123";

    const yamlContent = `
logging:
  level: debug
claude:
  max_concurrent_sessions: 5
scheduler:
  tasks:
    - name: test-task
      cron: "0 9 * * *"
      prompt: "Hello"
      enabled: true
`;
    writeFileSync(join(testDir, "config", "config.yaml"), yamlContent);

    const { loadConfig } = await import("../config.js");
    const config = loadConfig(testDir);

    expect(config.logging.level).toBe("debug");
    expect(config.claude.maxConcurrentSessions).toBe(5);
    expect(config.scheduler.tasks).toHaveLength(1);
    expect(config.scheduler.tasks[0]?.name).toBe("test-task");
  });

  it("should read .env file", async () => {
    // Clear any existing env vars first
    delete process.env["TELEGRAM_BOT_TOKEN"];
    delete process.env["ALLOWED_USER_IDS"];

    const envContent = `
TELEGRAM_BOT_TOKEN=from-env-file
ALLOWED_USER_IDS=999
LOG_LEVEL=warn
`;
    writeFileSync(join(testDir, ".env"), envContent);

    const { loadConfig } = await import("../config.js");
    const config = loadConfig(testDir);

    expect(config.telegram.botToken).toBe("from-env-file");
    expect(config.telegram.allowedUserIds).toContain(999);
  });
});
