import { describe, expect, it } from "vitest";
import { historyAccountFor } from "@/lib/calls/session";

const own = { name: "web db" };
const calls = { name: "calls db" };

describe("historyAccountFor: where a sign-in's call history is", () => {
  it("a sign-in that calls as another app account: that account, through the calls session", async () => {
    await expect(historyAccountFor("web-uid", own, { enabled: true, open: async () => ({ uid: "app-uid", db: calls }) })).resolves.toEqual({ uid: "app-uid", db: calls });
  });

  it("the sign-in is the app account: its own", async () => {
    await expect(historyAccountFor("app-uid", own, { enabled: true, open: async () => ({ uid: "app-uid", db: calls }) })).resolves.toEqual({ uid: "app-uid", db: own });
  });

  it("web calls off (production): its own; the session is never opened", async () => {
    let opened = false;
    await expect(historyAccountFor("web-uid", own, { enabled: false, open: async () => { opened = true; return { uid: "x", db: calls }; } })).resolves.toEqual({ uid: "web-uid", db: own });
    expect(opened).toBe(false);
  });

  it("no calls session (an error, or too slow): its own", async () => {
    await expect(historyAccountFor("web-uid", own, { enabled: true, open: async () => { throw new Error("no_account"); } })).resolves.toEqual({ uid: "web-uid", db: own });
    await expect(historyAccountFor("web-uid", own, { enabled: true, timeoutMs: 20, open: () => new Promise(() => {}) })).resolves.toEqual({ uid: "web-uid", db: own });
  });
});
