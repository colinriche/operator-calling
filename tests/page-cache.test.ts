import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetAll, isFresh, recall, remember } from "@/lib/page-cache";

afterEach(() => {
  forgetAll();
  vi.useRealTimers();
});

describe("page cache", () => {
  it("gives back what a page last showed, for the same person", () => {
    remember("u1", "dashboard", { calls: 3 });
    expect(recall("u1", "dashboard")).toEqual({ calls: 3 });
    expect(recall("u1", "other")).toBeUndefined();
  });

  it("never gives one person's data to another", () => {
    remember("u1", "dashboard", { calls: 3 });
    expect(recall("u2", "dashboard")).toBeUndefined();
    // Someone else storing empties the first person's copy.
    remember("u2", "groups", []);
    expect(recall("u1", "dashboard")).toBeUndefined();
  });

  it("is empty after signing out, and without a person", () => {
    remember("u1", "dashboard", { calls: 3 });
    forgetAll();
    expect(recall("u1", "dashboard")).toBeUndefined();
    remember(null, "dashboard", { calls: 1 });
    expect(recall(null, "dashboard")).toBeUndefined();
  });

  it("knows how old an entry is", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    remember("u1", "role", "admin");
    expect(isFresh("u1", "role", 60_000)).toBe(true);
    vi.setSystemTime(new Date("2026-12-03T12:01:01Z"));
    expect(isFresh("u1", "role", 60_000)).toBe(false);
    expect(isFresh("u2", "role", 60_000)).toBe(false);
  });
});
