import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { rememberedEnabled, runSteps } from "@/lib/calls/web-push";
import { openedRingFrom, openedRingQuery } from "@/lib/calls/push";

// Node has no localStorage: a small stand-in.
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
} as unknown as Storage;

describe("calls on, per account", () => {
  beforeEach(() => store.clear());

  it("off until turned on; on for the account that turned it on, off for another", () => {
    expect(rememberedEnabled()).toBe(false);
    localStorage.setItem("operator.browserCalls", "uid-a");
    expect(rememberedEnabled()).toBe(true);
    expect(rememberedEnabled("uid-a")).toBe(true);
    expect(rememberedEnabled("uid-b")).toBe(false);
  });

  it("an older build's \"1\" is on for any account until it is rewritten", () => {
    localStorage.setItem("operator.browserCalls", "1");
    expect(rememberedEnabled("uid-a")).toBe(true);
    expect(rememberedEnabled("uid-b")).toBe(true);
  });
});

describe("the sign-out steps", () => {
  it("run in order, and one failing or hanging does not stop the rest", async () => {
    const order: string[] = [];
    const out = await runSteps(
      [
        { name: "a", run: async () => void order.push("a") },
        { name: "b", run: async () => { order.push("b"); throw new Error("offline"); } },
        { name: "c", run: () => new Promise(() => { order.push("c"); }) },
        { name: "d", run: async () => void order.push("d") },
      ],
      30,
    );
    expect(order).toEqual(["a", "b", "c", "d"]);
    expect(out.map((o) => [o.name, o.ok])).toEqual([["a", true], ["b", false], ["c", false], ["d", true]]);
    expect(out[1].why).toBe("offline");
    expect(out[2].why).toBe("timed out");
  });
});

describe("the worker and the signed-out browser", () => {
  const sw = fs.readFileSync(path.join(__dirname, "../public/operator-calls-sw.js"), "utf8");

  it("shows nothing while the page's signed-out note is there, and says which account it rings for", () => {
    expect(sw).toContain('note("/__signedout")');
    expect(sw).toContain('note("/__account")');
    expect(sw).toContain('q.set("to", to)');
    // the check comes before the notification is shown
    expect(sw.indexOf('note("/__signedout")')).toBeLessThan(sw.indexOf("showNotification"));
  });

  it("uses the same names as the page", () => {
    const page = fs.readFileSync(path.join(__dirname, "../lib/calls/web-push.ts"), "utf8");
    for (const k of ['"/__signedout"', '"/__account"', '"operator-calls-state"']) expect(page).toContain(k);
    expect(sw).toContain("operator-calls-state");
  });
});

describe("a ring opened from the notification names the account it rang for", () => {
  const ring = { callId: "c-1", roomId: "r-1", callerId: "caller", callerName: "Ada", sentAt: 1_800_000_000_000, answer: true, decline: false, to: "callee-uid" };
  it("round trips; absent when the worker did not know", () => {
    expect(openedRingFrom(new URLSearchParams(openedRingQuery(ring)))).toEqual(ring);
    expect(openedRingFrom(new URLSearchParams(openedRingQuery({ ...ring, to: undefined })))?.to).toBeUndefined();
  });
});
