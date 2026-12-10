// The caller's ringback while the other phone rings: the UK double ring (400 + 450 Hz,
// 0.4 s on, 0.2 s off, 0.4 s on, 2 s off), made with Web Audio so there is no file to load.

export function createRingback() {
  let ctx: AudioContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function burst(at: number, length: number) {
    if (!ctx) return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.08, at + 0.01);
    gain.gain.setValueAtTime(0.08, at + length - 0.01);
    gain.gain.linearRampToValueAtTime(0, at + length);
    gain.connect(ctx.destination);
    for (const f of [400, 450]) {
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
    burst(t, 0.4);
    burst(t + 0.6, 0.4);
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
      timer = setInterval(cycle, 3000);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}
