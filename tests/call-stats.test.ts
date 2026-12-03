import { describe, expect, it } from "vitest";
import { chunks, connectionRate, summariseCallLogs } from "@/lib/call-stats";

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const at = (daysAgo: number, hour = 10) => new Date(2026, 11, 3 - daysAgo, hour);

describe("summariseCallLogs", () => {
  it("counts today's calls, and 30 days of completed and failed ones", () => {
    const s = summariseCallLogs(
      [
        { startedAt: at(0, 9), status: "completed" },
        { startedAt: at(0, 1), status: "missed" },
        { startedAt: at(1), status: "completed" },
        { startedAt: at(10), status: "cancelled" },
        { startedAt: at(29), status: "completed" },
        { startedAt: at(31), status: "completed" }, // too old
        { startedAt: null, status: "completed" }, // no time
      ],
      NOW
    );
    expect(s).toEqual({ callsToday: 2, completedCalls30d: 3, failedCalls30d: 2 });
  });

  it("other statuses count as calls today but neither completed nor failed", () => {
    expect(summariseCallLogs([{ startedAt: at(0), status: "active" }], NOW)).toEqual({
      callsToday: 1,
      completedCalls30d: 0,
      failedCalls30d: 0,
    });
  });
});

describe("connectionRate", () => {
  it("is the share answered, or a dash with no calls", () => {
    expect(connectionRate(3, 1)).toBe("75%");
    expect(connectionRate(0, 0)).toBe("-");
  });
});

describe("chunks", () => {
  it("splits for Firestore's 30-value limit", () => {
    expect(chunks(Array.from({ length: 65 }, (_, i) => i)).map((c) => c.length)).toEqual([30, 30, 5]);
  });
});
