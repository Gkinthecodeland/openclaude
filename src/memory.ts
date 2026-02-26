/**
 * Persistent memory layer for OpenClaude.
 * File-based memory stored in ~/.openclaude/memory/.
 * Injects relevant context into Claude CLI prompts.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { join, basename } from "node:path";
import type { OpenClaudeConfig, MemoryEntry } from "./types.js";
import { log } from "./logger.js";

export class MemoryManager {
  private readonly memoryDir: string;

  constructor(config: OpenClaudeConfig) {
    this.memoryDir = config.paths.memoryDir;
    this.ensureDir();
  }

  private ensureDir(): void {
    if (!existsSync(this.memoryDir)) {
      mkdirSync(this.memoryDir, { recursive: true });
      log.info(`Created memory directory: ${this.memoryDir}`);
    }
  }

  /**
   * Get a memory entry by key.
   */
  get(key: string): MemoryEntry | null {
    const filePath = this.keyToPath(key);
    if (!existsSync(filePath)) return null;

    try {
      const content = readFileSync(filePath, "utf-8");
      const parsed: unknown = JSON.parse(content);
      if (this.isMemoryEntry(parsed)) return parsed;
      return null;
    } catch (err) {
      log.error(`Failed to read memory key '${key}'`, err);
      return null;
    }
  }

  /**
   * Set a memory entry.
   */
  set(key: string, value: string, source: string = "manual"): void {
    const entry: MemoryEntry = {
      key,
      value,
      updatedAt: new Date().toISOString(),
      source,
    };

    const filePath = this.keyToPath(key);
    try {
      writeFileSync(filePath, JSON.stringify(entry, null, 2), "utf-8");
      log.debug(`Memory set: ${key}`);
    } catch (err) {
      log.error(`Failed to write memory key '${key}'`, err);
    }
  }

  /**
   * Delete a memory entry.
   */
  delete(key: string): boolean {
    const filePath = this.keyToPath(key);
    if (!existsSync(filePath)) return false;

    try {
      const { unlinkSync } = require("node:fs") as typeof import("node:fs");
      unlinkSync(filePath);
      log.debug(`Memory deleted: ${key}`);
      return true;
    } catch (err) {
      log.error(`Failed to delete memory key '${key}'`, err);
      return false;
    }
  }

  /**
   * List all memory keys.
   */
  listKeys(): string[] {
    try {
      return readdirSync(this.memoryDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => basename(f, ".json"));
    } catch (err) {
      log.error("Failed to list memory keys", err);
      return [];
    }
  }

  /**
   * Get all memory entries.
   */
  getAll(): MemoryEntry[] {
    return this.listKeys()
      .map((key) => this.get(key))
      .filter((entry): entry is MemoryEntry => entry !== null);
  }

  /**
   * Build a context string from memory to inject into Claude prompts.
   * Only includes entries relevant to the given prompt.
   */
  buildContext(prompt: string): string {
    const entries = this.getAll();
    if (entries.length === 0) return "";

    // Simple keyword matching to find relevant context
    const promptLower = prompt.toLowerCase();
    const relevant = entries.filter((entry) => {
      const keyLower = entry.key.toLowerCase();
      const valueLower = entry.value.toLowerCase();
      // Include if key words appear in prompt
      const keyWords = keyLower.split(/[-_\s]+/);
      return keyWords.some((word) => word.length > 2 && promptLower.includes(word));
    });

    // Also include entries marked as "always" source
    const alwaysEntries = entries.filter((entry) => entry.source === "always");

    const combined = [...new Set([...alwaysEntries, ...relevant])];
    if (combined.length === 0) return "";

    const lines = combined.map(
      (entry) => `- ${entry.key}: ${entry.value}`
    );

    return [
      "<memory>",
      "Relevant context from previous conversations:",
      ...lines,
      "</memory>",
      "",
    ].join("\n");
  }

  /**
   * Store a user preference from conversation.
   */
  storePreference(key: string, value: string): void {
    this.set(`pref-${key}`, value, "conversation");
  }

  /**
   * Store a fact learned during conversation.
   */
  storeFact(key: string, value: string): void {
    this.set(`fact-${key}`, value, "conversation");
  }

  /**
   * Store always-included context.
   */
  storeAlways(key: string, value: string): void {
    this.set(key, value, "always");
  }

  private keyToPath(key: string): string {
    // Sanitize key for filesystem
    const safe = key.replace(/[^a-zA-Z0-9_-]/g, "_");
    return join(this.memoryDir, `${safe}.json`);
  }

  private isMemoryEntry(value: unknown): value is MemoryEntry {
    if (value === null || typeof value !== "object") return false;
    const obj = value as Record<string, unknown>;
    return (
      typeof obj["key"] === "string" &&
      typeof obj["value"] === "string" &&
      typeof obj["updatedAt"] === "string" &&
      typeof obj["source"] === "string"
    );
  }
}
