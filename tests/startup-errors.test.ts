import { describe, expect, it } from "vitest";
import {
  groupIncidents,
  sanitizeDetails,
  validateMessages,
  validateReport,
  type IncidentRow,
} from "@/lib/startup-errors";

const good = {
  ref: "ABCDEFGH23",
  installId: "abcdefghijklmnop1234",
  code: "OP-DEVICE-TELECOM",
  appVersion: "1.0.0",
  build: "180",
  flavor: "dev",
  os: "android",
  osVersion: "15",
  device: "DOOGEE U11",
  details: "next_calls: System does not support feature android.software.telecom",
};

describe("validateReport", () => {
  it("accepts a good report and keeps only known fields", () => {
    const r = validateReport({ ...good, email: "a@b.com", userId: "u1" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.report.code).toBe("OP-DEVICE-TELECOM");
      expect(JSON.stringify(r.report)).not.toContain("a@b.com");
      expect(r.report).not.toHaveProperty("userId");
    }
  });
  it("rejects a bad reference, code or install id", () => {
    expect(validateReport({ ...good, ref: "abc" }).ok).toBe(false);
    expect(validateReport({ ...good, code: "evil<script>" }).ok).toBe(false);
    expect(validateReport({ ...good, installId: "x" }).ok).toBe(false);
    expect(validateReport(null).ok).toBe(false);
  });
});

describe("sanitizeDetails", () => {
  it("blanks emails, tokens, numbers, paths and url queries", () => {
    const s = sanitizeDetails(
      "fail for jo@example.com at https://x.test/a?token=SECRET Bearer abcdefghijkl1234 key AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA call +44 7700 900123 /Users/jules/app/x"
    );
    expect(s).not.toContain("jo@example.com");
    expect(s).not.toContain("SECRET");
    expect(s).not.toContain("abcdefghijkl1234");
    expect(s).not.toContain("AAAAAAAA");
    expect(s).not.toContain("7700");
    expect(s).not.toContain("/Users/jules");
    expect(s).toContain("https://x.test/a");
  });
  it("is short and survives non-strings", () => {
    expect(sanitizeDetails("x".repeat(5000)).length).toBeLessThanOrEqual(400);
    expect(sanitizeDetails(42)).toBe("");
  });
});

describe("validateMessages", () => {
  it("keeps set entries, drops empty ones, trims", () => {
    const r = validateMessages({
      "OP-NETWORK": { title: " Offline ", body: "Check Wi-Fi", helpUrl: "https://operatorcalling.com/faq" },
      "OP-UNKNOWN-1A2B": { title: "", body: "", helpUrl: "" },
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.messages)).toEqual(["OP-NETWORK"]);
      expect(r.messages["OP-NETWORK"].title).toBe("Offline");
    }
  });
  it("rejects a non-https link and a bad code", () => {
    expect(validateMessages({ "OP-NETWORK": { title: "x", helpUrl: "http://a.test" } }).ok).toBe(false);
    expect(validateMessages({ "OP-NETWORK": { title: "x", helpUrl: "javascript:alert(1)" } }).ok).toBe(false);
    expect(validateMessages({ nope: { title: "x" } }).ok).toBe(false);
  });
});

describe("groupIncidents", () => {
  const row = (o: Partial<IncidentRow>): IncidentRow => ({
    ref: "A", code: "OP-NETWORK", device: "Pixel", os: "android", osVersion: "15", appVersion: "1", build: "5",
    flavor: "dev", count: 1, firstSeen: "2026-12-15T10:00:00Z", lastSeen: "2026-12-15T10:00:00Z", details: "", ...o,
  });
  it("groups by code, device and build with counts and first/last seen", () => {
    const g = groupIncidents([
      row({ count: 2, firstSeen: "2026-12-15T09:00:00Z" }),
      row({ ref: "B", count: 3, lastSeen: "2026-12-15T12:00:00Z" }),
      row({ ref: "C", code: "OP-DEVICE-TELECOM", device: "DOOGEE U11" }),
    ]);
    expect(g).toHaveLength(2);
    const net = g.find((x) => x.code === "OP-NETWORK")!;
    expect(net.incidents).toBe(2);
    expect(net.occurrences).toBe(5);
    expect(net.firstSeen).toBe("2026-12-15T09:00:00Z");
    expect(net.lastSeen).toBe("2026-12-15T12:00:00Z");
    expect(g[0].code).toBe("OP-NETWORK"); // newest last seen first
  });
  it("filters", () => {
    const rows = [row({}), row({ ref: "B", device: "DOOGEE U11" })];
    expect(groupIncidents(rows, { device: "DOOGEE U11" })).toHaveLength(1);
    expect(groupIncidents(rows, { code: "OP-X" })).toHaveLength(0);
  });
});
