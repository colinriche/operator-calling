import { describe, expect, it } from "vitest";
import { approveMessages, approveResultFrom, normalizeDesktopCode } from "@/lib/desktop-login";

describe("normalizeDesktopCode", () => {
  it("accepts a code however it is typed", () => {
    expect(normalizeDesktopCode("k7qm 2xpd")).toBe("K7QM-2XPD");
    expect(normalizeDesktopCode("K7QM-2XPD")).toBe("K7QM-2XPD");
  });
  it("rejects anything else (the alphabet has no 0, O, 1, I or L)", () => {
    for (const bad of [undefined, null, "", "K7QM", "K7QM-2XP0", "K7QM-2XPDD", "L7QM-2XPD", "../etc"]) {
      expect(normalizeDesktopCode(bad as string | undefined)).toBeNull();
    }
  });
});

describe("approveResultFrom", () => {
  it("maps the server's answers", () => {
    expect(approveResultFrom(200, { status: "approved" })).toBe("approved");
    expect(approveResultFrom(404, { error: "no_account" })).toBe("no_account");
    expect(approveResultFrom(404, { error: "unknown_or_expired_code" })).toBe("expired");
    expect(approveResultFrom(409, { error: "already_used" })).toBe("used");
    expect(approveResultFrom(403, { error: "recent_sign_in_required" })).toBe("needs_recent_sign_in");
    expect(approveResultFrom(403, { error: "account_deleted" })).toBe("no_account");
    expect(approveResultFrom(429, {})).toBe("rate_limited");
    expect(approveResultFrom(500, null)).toBe("failed");
  });
  it("has a message for every failure", () => {
    for (const r of ["no_account", "expired", "used", "needs_recent_sign_in", "rate_limited", "failed"] as const) {
      expect(approveMessages[r].length).toBeGreaterThan(10);
    }
  });
});
