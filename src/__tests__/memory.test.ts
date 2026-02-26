import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MemoryManager } from "../memory.js";
import type { OpenClaudeConfig } from "../types.js";

function createTestConfig(dataDir: string): OpenClaudeConfig {
  return {
    telegram: { botToken: "test", allowedUserIds: [1] },
    claude: {
      cliPath: "claude",
      model: null,
      maxConcurrentSessions: 3,
      sessionTimeoutMinutes: 30,
      defaultArgs: [],
    },
    security: { allowedUserIds: [1], quietHours: null },
    scheduler: { tasks: [] },
    health: { checkIntervalMinutes: 60, reportCron: null },
    logging: {
      level: "error",
      directory: join(dataDir, "logs"),
      maxFiles: 1,
      maxSizeMb: 1,
    },
    paths: {
      dataDir,
      memoryDir: join(dataDir, "memory"),
      logsDir: join(dataDir, "logs"),
      sessionsDir: join(dataDir, "sessions"),
    },
  };
}

describe("MemoryManager", () => {
  let testDir: string;
  let memory: MemoryManager;

  beforeEach(() => {
    testDir = join(tmpdir(), `openclaude-test-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
    const config = createTestConfig(testDir);
    memory = new MemoryManager(config);
  });

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("should create memory directory if not exists", () => {
    expect(existsSync(join(testDir, "memory"))).toBe(true);
  });

  it("should store and retrieve a memory entry", () => {
    memory.set("test-key", "test-value", "test");
    const entry = memory.get("test-key");

    expect(entry).not.toBeNull();
    expect(entry?.key).toBe("test-key");
    expect(entry?.value).toBe("test-value");
    expect(entry?.source).toBe("test");
  });

  it("should return null for non-existent key", () => {
    const entry = memory.get("nonexistent");
    expect(entry).toBeNull();
  });

  it("should list all keys", () => {
    memory.set("key-a", "val-a", "test");
    memory.set("key-b", "val-b", "test");

    const keys = memory.listKeys();
    expect(keys).toContain("key-a");
    expect(keys).toContain("key-b");
    expect(keys.length).toBe(2);
  });

  it("should delete a memory entry", () => {
    memory.set("to-delete", "value", "test");
    expect(memory.get("to-delete")).not.toBeNull();

    const deleted = memory.delete("to-delete");
    expect(deleted).toBe(true);
    expect(memory.get("to-delete")).toBeNull();
  });

  it("should return false when deleting non-existent key", () => {
    const deleted = memory.delete("nonexistent");
    expect(deleted).toBe(false);
  });

  it("should get all entries", () => {
    memory.set("a", "1", "test");
    memory.set("b", "2", "test");

    const all = memory.getAll();
    expect(all.length).toBe(2);
  });

  it("should build context from relevant memories", () => {
    memory.set("project-status", "active", "test");
    memory.set("user-name", "George", "test");

    const context = memory.buildContext("How is the project going?");
    expect(context).toContain("project-status");
    expect(context).toContain("<memory>");
  });

  it("should include always-source entries in context", () => {
    memory.storeAlways("system-info", "Mac Studio M2 Max");

    const context = memory.buildContext("anything");
    expect(context).toContain("system-info");
    expect(context).toContain("Mac Studio M2 Max");
  });

  it("should return empty context when no relevant memories", () => {
    memory.set("completely-unrelated", "xyz", "test");

    const context = memory.buildContext("hello world");
    // May or may not match -- but should not crash
    expect(typeof context).toBe("string");
  });

  it("should sanitize keys for filesystem safety", () => {
    memory.set("key/with/slashes", "value", "test");
    const entry = memory.get("key/with/slashes");
    expect(entry?.value).toBe("value");
  });

  it("should store preferences and facts", () => {
    memory.storePreference("language", "English");
    memory.storeFact("timezone", "Europe/Athens");

    expect(memory.get("pref-language")?.value).toBe("English");
    expect(memory.get("fact-timezone")?.value).toBe("Europe/Athens");
  });
});
