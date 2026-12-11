// Keeps the call's sound playing (WEB-CALL-4 finding).
//
// Chrome on Android allows 10 audio outputs for the whole browser. When other tabs or apps
// hold them all, the call's audio gets no output: the call connects, the other side's audio
// arrives, and nothing is heard. The element may even say it is playing. What tells is the
// receiver's played-out sample count (totalSamplesReceived, concealment included), which
// grows only while the audio is being played out.
//
// While a call is connected the keeper checks that count every second. When it stalls, the
// keeper attaches the stream again (a new output is asked for) a few times; if the sound still
// does not play, the call bar says so and offers Try again (a tap also counts as the click
// some browsers need before sound), and still tries now and then by itself.

/** The parts of an audio element the keeper uses (an HTMLAudioElement in the page). */
export interface PlayableElement {
  readonly paused: boolean;
  srcObject: MediaProvider | null;
  play(): Promise<void>;
}

/** The receiver's played-out samples so far; null when the browser does not report them. */
export type PlayoutProbe = () => Promise<number | null>;

export interface AudioKeeperDeps {
  probe: PlayoutProbe;
  onBlocked: () => void;
  onRecovered: () => void;
  log?: (s: string) => void;
  /** Checks between tries (one check a second): the last try's wait ends in the warning. */
  waits?: number[];
  tickMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** Ticks to wait after each try: the warning comes about 10 s after the sound stops. */
export const KEEPER_WAITS = [1, 1, 2, 4];
/** Stalled checks in a row before the keeper acts (a single late stats read is not a stall). */
const STALLED = 2;
/** Checks between the quiet tries while the warning shows. */
const BLOCKED_EVERY = 5;

type Mode = "ok" | "trying" | "blocked" | "retrying";

export class AudioKeeper {
  private active = false;
  private mode: Mode = "ok";
  private stalled = 0;
  private tries = 0;
  private sinceTry = 0;
  private last: number | null = null;
  private timer: unknown = null;
  private readonly waits: number[];
  private readonly tickMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(
    private readonly el: PlayableElement,
    private readonly d: AudioKeeperDeps,
  ) {
    this.waits = d.waits ?? KEEPER_WAITS;
    this.tickMs = d.tickMs ?? 1000;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
  }

  get isBlocked() {
    return this.mode === "blocked" || this.mode === "retrying";
  }

  /** The call is connected: its sound must play from now on. */
  start() {
    if (this.active) return;
    this.active = true;
    this.mode = "ok";
    this.stalled = 0;
    this.last = null;
    this.schedule();
  }

  /** The call is over (or ending): silence is expected now. */
  stop() {
    this.active = false;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** The user pressed Try again. */
  retry() {
    if (!this.active || !this.isBlocked) return;
    this.mode = "retrying";
    this.attempt("Try again");
  }

  private schedule() {
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.tick();
    }, this.tickMs);
  }

  private async tick() {
    if (!this.active) return;
    let samples: number | null = null;
    try {
      samples = await this.d.probe();
    } catch {
      samples = null;
    }
    if (!this.active) return;
    // Without the count (a browser that does not report it), the element's own state is all.
    const playing = !this.el.paused && (samples === null || (this.last !== null && samples > this.last));
    const first = this.last === null && samples !== null;
    this.last = samples;
    if (first && !this.el.paused) return this.schedule(); // a baseline, nothing to compare yet
    if (playing) this.playing();
    else this.silent();
    if (this.active) this.schedule();
  }

  private playing() {
    this.stalled = 0;
    if (this.mode === "ok") return;
    const was = this.mode;
    this.mode = "ok";
    this.d.log?.(`remote audio playing again after ${this.tries} ${this.tries === 1 ? "try" : "tries"}${was === "retrying" ? " (Try again)" : ""}`);
    if (was === "blocked" || was === "retrying") this.d.onRecovered();
  }

  private silent() {
    this.stalled++;
    this.sinceTry++;
    if (this.mode === "ok") {
      if (this.stalled < STALLED) return;
      this.d.log?.(`remote audio not playing while connected${this.el.paused ? " (paused)" : " (no samples played)"}: attaching it again`);
      this.mode = "trying";
      this.tries = 0;
      return this.attempt();
    }
    if (this.mode === "trying" && this.sinceTry >= this.waits[this.tries - 1]) {
      if (this.tries < this.waits.length) return this.attempt();
      this.mode = "blocked";
      this.d.log?.(`remote audio still not playing after ${this.tries} tries: warning shown`);
      this.d.onBlocked();
    } else if (this.mode === "blocked" && this.sinceTry >= BLOCKED_EVERY) {
      // Still warning: a quiet try now and then, so the sound comes back by itself once
      // another tab or app lets an output go.
      this.attempt("while warning");
    } else if (this.mode === "retrying" && this.sinceTry >= STALLED) {
      this.mode = "blocked";
      this.d.log?.("remote audio still not playing after Try again: warning kept");
      this.d.onBlocked();
    }
  }

  /** Attaches the stream again (the browser asks for a new output) and plays it. */
  private attempt(why?: string) {
    this.tries = why ? this.tries : this.tries + 1;
    this.sinceTry = 0;
    const stream = this.el.srcObject;
    this.el.srcObject = null;
    this.el.srcObject = stream;
    this.el.play().catch((err) => this.d.log?.(`remote audio play failed${why ? ` (${why})` : ""}: ${err?.name ?? err}`));
  }
}
