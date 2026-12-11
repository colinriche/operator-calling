import { describe, expect, it } from "vitest";
import { AudioKeeper, KEEPER_WAITS, type PlayableElement } from "@/lib/calls/audio-keeper";

/**
 * A call's audio element over a browser whose outputs may be used up: while [free] is false,
 * an attached stream plays out nothing (the element still says it plays, as Chrome's does);
 * once free, the next attach gets an output. Ticks run by hand.
 */
function rig() {
  const world = { free: true, output: true, samples: 0, attaches: 0 };
  const el: PlayableElement = {
    paused: false,
    srcObject: {} as MediaProvider,
    play: () => Promise.resolve(),
  };
  // Re-attaching (srcObject set) asks for a new output.
  let src = el.srcObject;
  Object.defineProperty(el, "srcObject", {
    get: () => src,
    set: (v) => {
      src = v;
      if (v) {
        world.attaches++;
        world.output = world.free;
      }
    },
  });
  const timers: (() => void)[] = [];
  const events: string[] = [];
  const logs: string[] = [];
  const keeper = new AudioKeeper(el, {
    probe: async () => {
      if (world.output) world.samples += 480;
      return world.samples;
    },
    onBlocked: () => events.push("blocked"),
    onRecovered: () => events.push("recovered"),
    log: (s) => logs.push(s),
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => timers.splice(0),
  });
  /** Runs [n] one-second checks. */
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i++) {
      const t = timers.shift();
      if (!t) return;
      t();
      for (let k = 0; k < 5; k++) await Promise.resolve();
    }
  };
  return { world, keeper, events, logs, ticks };
}

describe("AudioKeeper: the call's sound keeps playing", () => {
  it("does nothing while the sound plays out", async () => {
    const r = rig();
    r.keeper.start();
    await r.ticks(20);
    expect(r.events).toEqual([]);
    expect(r.world.attaches).toBe(0);
  });

  it("attaches the stream again when nothing plays out, and the sound comes back with no warning", async () => {
    const r = rig();
    r.world.free = false;
    r.world.output = false;
    r.keeper.start();
    await r.ticks(3); // baseline, then two stalled checks: the first try
    expect(r.world.attaches).toBe(1);
    r.world.free = true; // an output frees up
    await r.ticks(4);
    expect(r.world.attaches).toBe(2);
    expect(r.events).toEqual([]);
    expect(r.logs.some((l) => l.startsWith("remote audio playing again after 2 tries"))).toBe(true);
    expect(r.keeper.isBlocked).toBe(false);
  });

  it("warns after its tries (about 10 s), keeps the warning on a failed Try again, and clears it once the sound plays", async () => {
    const r = rig();
    r.world.free = false;
    r.world.output = false;
    r.keeper.start();
    for (let n = 0; n < 30 && !r.events.length; n++) await r.ticks(1);
    expect(r.world.attaches).toBe(KEEPER_WAITS.length);
    expect(r.events).toEqual(["blocked"]);
    r.keeper.retry();
    await r.ticks(5);
    expect(r.events).toEqual(["blocked", "blocked"]);
    r.world.free = true;
    r.keeper.retry();
    await r.ticks(3);
    expect(r.events).toEqual(["blocked", "blocked", "recovered"]);
    expect(r.keeper.isBlocked).toBe(false);
  });

  it("while warning, it tries now and then by itself: the sound comes back once an output frees up", async () => {
    const r = rig();
    r.world.free = false;
    r.world.output = false;
    r.keeper.start();
    await r.ticks(12);
    expect(r.events).toEqual(["blocked"]);
    r.world.free = true;
    await r.ticks(8);
    expect(r.events).toEqual(["blocked", "recovered"]);
    expect(r.keeper.isBlocked).toBe(false);
  });

  it("the warning comes within 12 s of the sound stopping", async () => {
    const r = rig();
    r.world.free = false;
    r.world.output = false;
    r.keeper.start();
    let n = 0;
    while (!r.events.length && n < 30) {
      await r.ticks(1);
      n++;
    }
    expect(n).toBeLessThanOrEqual(12);
  });

  it("stops checking when the call ends", async () => {
    const r = rig();
    r.keeper.start();
    r.keeper.stop();
    r.world.output = false;
    await r.ticks(20);
    expect(r.events).toEqual([]);
    expect(r.world.attaches).toBe(0);
  });
});
