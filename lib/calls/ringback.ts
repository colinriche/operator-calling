// The caller's ringback while the other phone rings: the UK double ring (400 + 450 Hz,
// 0.4 s on, 0.2 s off, 0.4 s on, 2 s off), made with Web Audio so there is no file to load.

/** The caller hears the UK double ring; the callee's ringtone is brighter and louder. */
export interface ToneShape {
  freqs: number[];
  gain: number;
  bursts: [offset: number, length: number][];
  everyMs: number;
}

export const RINGBACK: ToneShape = { freqs: [400, 450], gain: 0.08, bursts: [[0, 0.4], [0.6, 0.4]], everyMs: 3000 };
export const RINGTONE: ToneShape = { freqs: [660, 880], gain: 0.18, bursts: [[0, 0.25], [0.35, 0.25], [0.7, 0.25]], everyMs: 2000 };

export function createRingtone() {
  return createRingback(RINGTONE);
}

export function createRingback(shape: ToneShape = RINGBACK) {
  let ctx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function burst(at: number, length: number) {
    if (!ctx) return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(shape.gain, at + 0.01);
    gain.gain.setValueAtTime(shape.gain, at + length - 0.01);
    gain.gain.linearRampToValueAtTime(0, at + length);
    gain.connect(ctx.destination);
    for (const f of shape.freqs) {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(gain);
      o.start(at);
      o.stop(at + length);
    }
  }

  function cycle() {
    if (!ctx) return;
    const t = ctx.currentTime + 0.05;
    for (const [offset, length] of shape.bursts) burst(t + offset, length);
  }

  return {
    start() {
      if (timer) return;
      try {
        ctx = new AudioContext();
      } catch {
        return;
      }
      cycle();
      timer = setInterval(cycle, shape.everyMs);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}
