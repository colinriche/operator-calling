import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { get, set, update, checkRateLimit } = vi.hoisted(() => ({
  get: vi.fn(), set: vi.fn(), update: vi.fn(), checkRateLimit: vi.fn(),
}));

vi.mock("@/lib/waitlist/server", () => ({
  waitlistDb: () => ({
    collection: () => ({ doc: () => ({}) }),
    runTransaction: async (fn: (tx: unknown) => Promise<void>) => fn({ get, set, update }),
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  STARTUP_LIMITS: { reportInstall: { limit: 1, windowSeconds: 1 }, reportIp: { limit: 1, windowSeconds: 1 }, lookup: { limit: 1, windowSeconds: 1 } },
  checkRateLimit,
}));

const body = {
  ref: "ABCDEFGH23", installId: "abcdefghijklmnop1234", code: "OP-DEVICE-TELECOM", appVersion: "1.0.0",
  build: "180", flavor: "dev", os: "android", osVersion: "15", device: "DOOGEE U11", details: "boom for a@b.com",
};
const post = (b: unknown) =>
  new NextRequest("http://localhost/api/startup-errors", { method: "POST", body: typeof b === "string" ? b : JSON.stringify(b) });

let POST: (r: NextRequest) => Promise<Response>;
beforeAll(async () => { ({ POST } = await import("@/app/api/startup-errors/route")); }, 60_000);
beforeEach(() => {
  get.mockReset(); set.mockReset(); update.mockReset();
  checkRateLimit.mockReset().mockResolvedValue({ allowed: true, remaining: 1, resetAt: new Date() });
});

describe("POST /api/startup-errors", () => {
  it("creates a new incident with sanitised details and no install id", async () => {
    get.mockResolvedValue({ exists: false });
    const res = await POST(post(body));
    expect(res.status).toBe(200);
    const saved = set.mock.calls[0][1];
    expect(saved.code).toBe("OP-DEVICE-TELECOM");
    expect(saved.count).toBe(1);
    expect(JSON.stringify(saved)).not.toContain("a@b.com");
    expect(JSON.stringify(saved)).not.toContain("abcdefghijklmnop1234");
  });
  it("counts a repeat instead of storing another", async () => {
    get.mockResolvedValue({ exists: true });
    await POST(post(body));
    expect(set).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
  });
  it("rejects bad input, oversize bodies and rate-limited callers", async () => {
    expect((await POST(post({ ...body, code: "bad" }))).status).toBe(400);
    expect((await POST(post("x".repeat(9000)))).status).toBe(413);
    expect((await POST(post("{nope"))).status).toBe(400);
    checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, resetAt: new Date() });
    expect((await POST(post(body))).status).toBe(429);
  });
});
