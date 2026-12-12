import { describe, expect, it } from "vitest";
import { claimWhenRoomExists } from "@/lib/calls/call-backend";

const denied = () => Object.assign(new Error("denied"), { code: "permission-denied" });

/** A room that is written after [appearsAfterWrites] refused writes; [holder]: a claim already there. */
function room(opts: { appearsAfterWrites?: number; holder?: { uid: string; device: string }; never?: boolean }) {
  let writes = 0;
  let exists = opts.appearsAfterWrites === undefined && !opts.never;
  const log: string[] = [];
  const waits: number[] = [];
  return {
    log,
    waits,
    get writes() { return writes; },
    deps: {
      write: async () => {
        writes++;
        if (!exists || opts.holder) throw denied();
      },
      read: async () => ({ exists, by: exists ? opts.holder : undefined }),
      roomAppears: async (ms: number) => {
        waits.push(ms);
        if (opts.never) return false;
        exists = true;
        return true;
      },
      mine: (by: { uid?: string; device?: string }) => by.uid === "me" && by.device === "web:mine",
      log: (s: string) => log.push(s),
    },
  };
}

describe("claimWhenRoomExists", () => {
  it("claims a room that is there", async () => {
    const r = room({});
    await expect(claimWhenRoomExists(r.deps)).resolves.toBe(true);
    expect(r.writes).toBe(1);
    expect(r.waits).toEqual([]);
  });

  it("waits for a room the caller has not written yet, then claims it", async () => {
    const r = room({ appearsAfterWrites: 1 });
    await expect(claimWhenRoomExists({ ...r.deps, waitMs: 15000 })).resolves.toBe(true);
    expect(r.writes).toBe(2);
    expect(r.waits).toEqual([15000]);
    expect(r.log.join()).toContain("not there yet");
  });

  it("another device's claim: false, no waiting", async () => {
    const r = room({ holder: { uid: "me", device: "phone" } });
    await expect(claimWhenRoomExists(r.deps)).resolves.toBe(false);
    expect(r.waits).toEqual([]);
  });

  it("this device's own earlier claim: true", async () => {
    const r = room({ holder: { uid: "me", device: "web:mine" } });
    await expect(claimWhenRoomExists(r.deps)).resolves.toBe(true);
  });

  it("a room that never comes: room gone", async () => {
    const r = room({ never: true });
    await expect(claimWhenRoomExists(r.deps)).rejects.toThrow("room gone");
    expect(r.writes).toBe(1);
  });

  it("a deleted room (not-found) and other errors are thrown", async () => {
    await expect(claimWhenRoomExists({ ...room({}).deps, write: async () => { throw Object.assign(new Error("x"), { code: "not-found" }); } })).rejects.toThrow("room gone");
    await expect(claimWhenRoomExists({ ...room({}).deps, write: async () => { throw Object.assign(new Error("offline"), { code: "unavailable" }); } })).rejects.toThrow("offline");
  });
});
