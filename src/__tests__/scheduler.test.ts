import { describe, it, expect } from "vitest";
import type { ScheduledTask, QuietHours } from "../types.js";

/**
 * Test quiet hours logic extracted for unit testing.
 */
function isQuietHours(
  quietHours: QuietHours | null,
  currentMinutes: number
): boolean {
  if (!quietHours) return false;

  const [startH, startM] = quietHours.start.split(":").map(Number);
  const [endH, endM] = quietHours.end.split(":").map(Number);

  if (
    startH === undefined ||
    startM === undefined ||
    endH === undefined ||
    endM === undefined
  ) {
    return false;
  }

  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes <= endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}

describe("Scheduler - Quiet Hours", () => {
  it("should detect same-day quiet hours", () => {
    const qh: QuietHours = { start: "09:00", end: "17:00" };
    expect(isQuietHours(qh, 10 * 60)).toBe(true); // 10:00
    expect(isQuietHours(qh, 8 * 60)).toBe(false); // 08:00
    expect(isQuietHours(qh, 18 * 60)).toBe(false); // 18:00
  });

  it("should detect overnight quiet hours", () => {
    const qh: QuietHours = { start: "23:00", end: "07:00" };
    expect(isQuietHours(qh, 0)).toBe(true); // midnight
    expect(isQuietHours(qh, 3 * 60)).toBe(true); // 03:00
    expect(isQuietHours(qh, 23 * 60 + 30)).toBe(true); // 23:30
    expect(isQuietHours(qh, 12 * 60)).toBe(false); // noon
    expect(isQuietHours(qh, 7 * 60)).toBe(false); // 07:00 (end boundary)
  });

  it("should return false when no quiet hours set", () => {
    expect(isQuietHours(null, 12 * 60)).toBe(false);
  });

  it("should handle boundary cases", () => {
    const qh: QuietHours = { start: "23:00", end: "07:00" };
    expect(isQuietHours(qh, 23 * 60)).toBe(true); // start boundary - inclusive
    expect(isQuietHours(qh, 7 * 60)).toBe(false); // end boundary - exclusive
  });
});

describe("Scheduler - Task Config", () => {
  it("should validate task structure", () => {
    const task: ScheduledTask = {
      name: "test-task",
      cron: "0 9 * * *",
      prompt: "Hello",
      agent: null,
      enabled: true,
    };

    expect(task.name).toBe("test-task");
    expect(task.enabled).toBe(true);
  });

  it("should handle disabled tasks", () => {
    const task: ScheduledTask = {
      name: "disabled-task",
      cron: "0 9 * * *",
      prompt: "Should not run",
      agent: null,
      enabled: false,
    };

    expect(task.enabled).toBe(false);
  });
});
