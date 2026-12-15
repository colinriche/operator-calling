// A direct call in the browser, as the phone app's engine runs it (engine.dart):
//
//   outgoing: idle → dialing → connecting → connected ⇄ reconnecting → ending → ended(reason)
//   incoming: idle → ringing → preparing → connecting → connected ⇄ reconnecting → ending → ended
//
// `reduce` is pure (tested): one event in, the new state and the timers to start or cancel.
// `OutgoingCall` / `IncomingCall` run it: the checks, the ring, the claim, the P2P transport,
// the teardown (end push, busy flag and room, call log), in the app's order.

import { doc, onSnapshot, type Firestore } from "firebase/firestore";
import { CallBackend, type Callee } from "./call-backend";
import { iceConfiguration } from "./ice-servers";
import { P2PTransport, type TransportSignal } from "./p2p-transport";

export type Phase = "idle" | "dialing" | "ringing" | "preparing" | "connecting" | "connected" | "reconnecting" | "ending" | "ended";
export type EndReason = "localHangup" | "remoteHangup" | "declined" | "missed" | "timeout" | "failed" | "answeredElsewhere" | "declinedElsewhere";
export type Timer = "dial" | "ring" | "prepare" | "connect" | "reconnect";

/** The app's waits (CallTimeouts). */
export const TIMEOUTS: Record<Timer, number> = { dial: 60_000, ring: 60_000, prepare: 15_000, connect: 20_000, reconnect: 30_000 };

export interface CallState {
  /** Media came up before the answer (or this side's setup) was processed. */
  mediaUp?: boolean;
  phase: Phase;
  endReason?: EndReason;
  wasConnected: boolean;
  outgoing: boolean;
}

export type CallEvent =
  | { kind: "dial" }
  | { kind: "incoming" }
  | { kind: "accept" }
  | { kind: "decline" }
  | { kind: "remoteAnswered" }
  | { kind: "transportReady" }
  | { kind: "mediaConnected" }
  | { kind: "mediaLost" }
  | { kind: "hangup" }
  | { kind: "remoteEnded" }
  | { kind: "answeredElsewhere" }
  | { kind: "declinedElsewhere" }
  | { kind: "failed"; why: string }
  | { kind: "timerFired"; timer: Timer }
  | { kind: "teardownDone" };

export type Effect = { kind: "start"; timer: Timer } | { kind: "cancel"; timer: Timer } | { kind: "teardown"; reason: EndReason } | { kind: "ignored"; why: string };

export const initialState = (outgoing = true): CallState => ({ phase: "idle", wasConnected: false, outgoing });

function end(s: CallState, reason: EndReason) {
  return { state: { ...s, phase: "ending" as Phase, endReason: reason }, effects: [{ kind: "teardown", reason } as Effect] };
}

export function reduce(s: CallState, e: CallEvent): { state: CallState; effects: Effect[] } {
  const ignore = (why: string) => ({ state: s, effects: [{ kind: "ignored", why } as Effect] });
  if (s.phase === "ended") return ignore("call already ended");
  if (s.phase === "ending") return e.kind === "teardownDone" ? { state: { ...s, phase: "ended" }, effects: [] } : ignore("call is ending");
  switch (e.kind) {
    case "dial":
      if (s.phase !== "idle") return ignore("not idle");
      return { state: { ...s, phase: "dialing" }, effects: [{ kind: "start", timer: "dial" }] };
    case "incoming":
      if (s.phase !== "idle") return ignore(`already ${s.phase}`);
      return { state: { ...s, phase: "ringing" }, effects: [{ kind: "start", timer: "ring" }] };
    case "accept":
      if (s.phase !== "ringing") return ignore(`accept while ${s.phase}`);
      return { state: { ...s, phase: "preparing" }, effects: [{ kind: "cancel", timer: "ring" }, { kind: "start", timer: "prepare" }] };
    case "decline":
      return end(s, s.phase === "ringing" ? "declined" : "localHangup");
    case "remoteAnswered":
      if (s.phase !== "dialing") return ignore("not dialing");
      if (s.mediaUp) return { state: { ...s, phase: "connected", wasConnected: true }, effects: [{ kind: "cancel", timer: "dial" }] };
      return { state: { ...s, phase: "connecting" }, effects: [{ kind: "cancel", timer: "dial" }, { kind: "start", timer: "connect" }] };
    case "transportReady":
      if (s.phase !== "preparing") return ignore("not preparing");
      if (s.mediaUp) return { state: { ...s, phase: "connected", wasConnected: true }, effects: [{ kind: "cancel", timer: "prepare" }] };
      return { state: { ...s, phase: "connecting" }, effects: [{ kind: "cancel", timer: "prepare" }, { kind: "start", timer: "connect" }] };
    case "mediaConnected":
      if (s.phase === "connected") return ignore("already connected");
      if (s.phase === "dialing" || s.phase === "preparing") {
        return { state: { ...s, mediaUp: true }, effects: [{ kind: "ignored", why: `media up while ${s.phase}: remembered` }] };
      }
      if (s.phase !== "connecting" && s.phase !== "reconnecting") return ignore(`media up while ${s.phase}`);
      return {
        state: { ...s, phase: "connected", wasConnected: true },
        effects: [{ kind: "cancel", timer: s.phase === "connecting" ? "connect" : "reconnect" }],
      };
    case "mediaLost":
      if (s.mediaUp && (s.phase === "dialing" || s.phase === "preparing")) return { state: { ...s, mediaUp: false }, effects: [] };
      if (s.phase !== "connected") return ignore(`media lost while ${s.phase}`);
      return { state: { ...s, phase: "reconnecting" }, effects: [{ kind: "start", timer: "reconnect" }] };
    case "hangup":
      return end(s, s.phase === "ringing" ? "declined" : "localHangup");
    case "remoteEnded":
      // Cancelled before this side answered: a missed call.
      return end(s, s.phase === "ringing" ? "missed" : "remoteHangup");
    case "answeredElsewhere":
      return end(s, "answeredElsewhere");
    case "declinedElsewhere":
      return end(s, "declinedElsewhere");
    case "failed":
      return end(s, "failed");
    case "timerFired": {
      const live = {
        dial: s.phase === "dialing",
        ring: s.phase === "ringing",
        prepare: s.phase === "preparing",
        connect: s.phase === "connecting",
        reconnect: s.phase === "reconnecting",
      }[e.timer];
      if (!live) return ignore(`${e.timer} timer is stale (${s.phase})`);
      return end(s, e.timer === "ring" ? "missed" : "timeout");
    }
    case "teardownDone":
      return ignore("not ending");
  }
}

/**
 * Whether ending for [reason] tells the other side (the end push, and a VoIP cancel if an
 * outgoing call never connected). Not when the other side ended it (engine.dart
 * teardownSteps): an iPhone must report every VoIP push to CallKit, so a cancel after its own
 * decline flashed the incoming-call banner (CALL-07 bug 1). Not when another device of this
 * user answered: that device owns the call.
 */
export const signalsRemote = (reason: EndReason) =>
  reason !== "remoteHangup" && reason !== "missed" && reason !== "answeredElsewhere" && reason !== "declinedElsewhere";

/**
 * Whether the end releases the busy flag, deletes the room and logs the call. Never when
 * another device of this user answered: the room and the busy flag (same uid) are that
 * device's live call, and it logs the call.
 */
export const ownsTheCall = (reason: EndReason) => reason !== "answeredElsewhere" && reason !== "declinedElsewhere";

/** Why a call could not start: the microphone refused, in use by another app, or the rest. */
export type StartFailure = "microphone" | "microphoneBusy" | "transport";

export function startFailure(e: unknown): StartFailure {
  const name = e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "NotFoundError" || name === "SecurityError") return "microphone";
  if (name === "NotReadableError" || name === "AbortError") return "microphoneBusy";
  return "transport";
}

/** The status line, in the app's words. */
export function statusText(s: CallState): string {
  switch (s.phase) {
    case "idle":
      return s.outgoing ? "Calling…" : "Incoming call";
    case "dialing":
      return "Calling…";
    case "ringing":
      return "Incoming call";
    case "preparing":
    case "connecting":
      return "Connecting…";
    case "connected":
      return "Connected";
    case "reconnecting":
      return "Reconnecting…";
    case "ending":
      return "Ending…";
    case "ended":
      return endText(s) ?? "Call ended";
  }
}

/** Why it ended, when there is something to say (call_overlay.dart endReasonText). */
export function endText(s: CallState): string | null {
  switch (s.endReason) {
    case "timeout":
      return s.outgoing && !s.wasConnected ? "No answer" : "Call failed";
    case "failed":
      return "Call failed";
    case "remoteHangup":
      return s.outgoing && !s.wasConnected ? "Not answered" : null;
    case "answeredElsewhere":
      return "Answered on another device";
    case "declinedElsewhere":
      return "Declined on another device";
    case "declined":
      return "Declined";
    default:
      return null;
  }
}

/** The event a transport report becomes (coordinator.dart). */
export function eventOf(sig: TransportSignal): CallEvent | null {
  switch (sig) {
    case "answered":
      return { kind: "remoteAnswered" };
    case "ready":
      return { kind: "transportReady" };
    case "connected":
    case "restored":
      return { kind: "mediaConnected" };
    case "lost":
      return { kind: "mediaLost" };
    case "remoteEnded":
      return { kind: "remoteEnded" };
    case "peerLost":
      return { kind: "failed", why: "partner heartbeat lost" };
    case "answeredElsewhere":
      return { kind: "answeredElsewhere" };
  }
}

export interface CallView {
  callId: string;
  roomId: string;
  /** The other person. */
  peer: Callee;
  outgoing: boolean;
  state: CallState;
  status: string;
  connectedAt: number | null;
  muted: boolean;
}

export interface CallDeps {
  db: Firestore;
  myUid: string;
  idToken: () => Promise<string>;
  remoteAudio: HTMLAudioElement;
  onView: (v: CallView) => void;
  log?: (s: string) => void;
  /** Ringback (outgoing, while dialing) or ringtone (incoming, while ringing). */
  tone?: { start(): void; stop(): void; blocked?(): boolean };
  now?: () => number;
  newId?: () => string;
  getMic?: () => Promise<MediaStream>;
}

/** @deprecated name kept for phase 1 callers. */
export type OutgoingDeps = CallDeps;

export abstract class WebCall {
  abstract readonly callId: string;
  abstract readonly roomId: string;
  protected state: CallState;
  protected timers = new Map<Timer, ReturnType<typeof setTimeout>>();
  protected transport?: P2PTransport;
  protected backend: CallBackend;
  protected startedAt: number;
  protected connectedAt: number | null = null;
  protected muted = false;
  protected lines: string[] = [];
  protected now: () => number;

  constructor(
    protected deps: CallDeps,
    readonly peer: Callee,
    outgoing: boolean,
  ) {
    this.now = deps.now ?? Date.now;
    this.state = initialState(outgoing);
    this.startedAt = this.now();
    this.backend = new CallBackend(deps.db, deps.myUid, deps.idToken, (m) => this.say(`backend ${m}`));
  }

  /** @deprecated phase 1 name of [peer]. */
  get callee(): Callee {
    return this.peer;
  }

  protected say(s: string) {
    const line = `${new Date(this.now()).toISOString()} ${this.callId.slice(0, 8)} ${s}`;
    this.lines.push(line);
    if (this.lines.length > 400) this.lines.shift();
    this.deps.log?.(line);
  }

  view(): CallView {
    return {
      callId: this.callId,
      roomId: this.roomId,
      peer: this.peer,
      outgoing: this.state.outgoing,
      state: this.state,
      status: statusText(this.state),
      connectedAt: this.connectedAt,
      muted: this.muted,
    };
  }

  protected dispatch(e: CallEvent) {
    const before = this.state.phase;
    const { state, effects } = reduce(this.state, e);
    this.state = state;
    if (state.phase !== before) this.say(`${before} → ${state.phase} (${e.kind})${state.endReason && state.phase === "ending" ? ` reason=${state.endReason}` : ""}`);
    if (state.phase === "connected" && this.connectedAt === null) this.connectedAt = this.now();
    if (state.phase !== "dialing" && state.phase !== "ringing") this.deps.tone?.stop();
    for (const f of effects) {
      if (f.kind === "start") {
        clearTimeout(this.timers.get(f.timer));
        this.timers.set(f.timer, setTimeout(() => this.dispatch({ kind: "timerFired", timer: f.timer }), TIMEOUTS[f.timer]));
      } else if (f.kind === "cancel") {
        clearTimeout(this.timers.get(f.timer));
        this.timers.delete(f.timer);
      } else if (f.kind === "ignored") {
        this.say(`ignored ${e.kind}: ${f.why}`);
      } else if (f.kind === "teardown") {
        void this.teardown(f.reason);
      }
    }
    this.deps.onView(this.view());
  }

  protected makeTransport(initiator: boolean, claim?: () => Promise<boolean>) {
    this.transport = new P2PTransport({
      db: this.deps.db,
      myUid: this.deps.myUid,
      roomId: this.roomId,
      initiator,
      claim,
      configuration: () => iceConfiguration(this.deps.idToken, (m) => this.say(m)),
      onSignal: (sig) => {
        const ev = eventOf(sig);
        if (ev) this.dispatch(ev);
      },
      onFailed: (why) => this.dispatch({ kind: "failed", why }),
      remoteAudio: this.deps.remoteAudio,
      log: (m) => this.say(m),
      getMic: this.deps.getMic,
    });
    return this.transport;
  }

  /** Starts the transport; a failure ends the call. Resolves to why it failed, or null. */
  protected startTransport(): Promise<StartFailure | null> {
    return this.transport!.start().then(
      () => null,
      (e) => {
        this.say(`transport start failed: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`);
        const why = startFailure(e);
        this.dispatch({ kind: "failed", why });
        return why;
      },
    );
  }

  /**
   * An end that stays in this browser: nothing sent, the room left alone, no log; only the
   * busy flag this browser set. IncomingCall: a failure before it holds the claim, so the
   * user's phone may still answer.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected async endsHereOnly(reason: EndReason): Promise<boolean> {
    return false;
  }

  hangup() {
    this.dispatch({ kind: "hangup" });
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.transport?.setMuted(m);
    this.deps.onView(this.view());
  }

  inboundAudio() {
    return this.transport?.inboundAudio() ?? Promise.resolve({ energy: 0, packets: 0, bytesSent: 0, samples: null });
  }

  protected async step(name: string, f: () => Promise<void>) {
    const t0 = this.now();
    try {
      await f();
      this.say(`teardown ${name} ok (${this.now() - t0} ms)`);
    } catch (e) {
      this.say(`teardown ${name} FAILED: ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Whether a missed ring is logged here (the incoming side decides; see IncomingCall). */
  protected logsMissed(): Promise<boolean> {
    return Promise.resolve(true);
  }

  /** Called first when the call ends. */
  protected stopWatching() {}

  private async teardown(reason: EndReason) {
    this.say(`ending: ${reason}`);
    this.stopWatching();
    this.deps.tone?.stop();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const connected = this.state.wasConnected;
    const outgoing = this.state.outgoing;
    await this.step("closeTransport", async () => this.transport?.close());
    // As the app (_bg): the end push, the busy flag and room, and the call log run in the
    // background, in order; the call is over for the user once the media is closed.
    const ended = this.now();
    void (async () => {
      // The end push and the room's deletion go together: the other side ends on whichever
      // comes first (the push alone takes about 2 s through the functions).
      const local = await this.endsHereOnly(reason);
      if (local) this.say("ended in this browser only: the call still rings the user's other devices");
      await Promise.all([
        signalsRemote(reason) && !local ? this.step("signalRemote", () => this.backend.signalEnd(this.peer, this.callId, this.roomId, { connected, outgoing })) : null,
        // A ring that stopped here (cancelled, or this browser's ring timer) never touched the
        // busy flag, and the room may still ring the user's phone: leave both alone.
        local
          ? this.step("releaseBusy", () => this.backend.releaseBusy(this.callId, this.roomId))
          : ownsTheCall(reason) && reason !== "missed"
            ? this.step("updateBackend", () => this.backend.release(this.callId, this.roomId))
            : null,
      ]);
      if (!ownsTheCall(reason) || local) return;
      if (reason === "missed" && !(await this.logsMissed())) return this.say("missed ring not logged here (the phone logs it)");
      await this.step("writeCallLog", () =>
        this.backend.writeCallLog({
          callId: this.callId,
          roomId: this.roomId,
          peerId: this.peer.uid,
          peerName: this.peer.name,
          outgoing,
          startedAt: this.startedAt,
          connectedAt: this.connectedAt,
          endedAt: ended,
          log: this.lines,
        }),
      );
    })();
    this.dispatch({ kind: "teardownDone" });
  }
}

export class OutgoingCall extends WebCall {
  readonly callId: string;
  readonly roomId: string;

  constructor(deps: CallDeps, callee: Callee) {
    super(deps, callee, true);
    const id = deps.newId ?? (() => crypto.randomUUID());
    this.callId = id();
    this.roomId = id();
  }

  /** Rings the callee and starts the call: "ok", or why it could not start. */
  async start(): Promise<"ok" | StartFailure | "unreachable"> {
    this.say(`calling ${this.peer.uid.slice(0, 6)} (${this.peer.hasVoip ? "VoIP" : "FCM"})`);
    this.dispatch({ kind: "dial" });
    this.deps.tone?.start();
    this.makeTransport(true);
    this.backend.markBusy(this.roomId).catch((e) => this.say(`markBusy failed: ${e?.code ?? e}`));
    // As the app (_direct): the transport starts and the ring goes out at once; the callee
    // waits for the room ("room not there yet") if the push beats the offer.
    const transport = this.startTransport();
    let rang = false;
    try {
      rang = await this.backend.ring(this.peer, this.callId, this.roomId);
      if (!rang) this.dispatch({ kind: "failed", why: "ring push refused" });
    } catch (e) {
      this.dispatch({ kind: "failed", why: `ring push failed: ${e}` });
    }
    this.say(rang ? "ring sent" : "ring not sent");
    return (await transport) ?? (rang ? "ok" : "unreachable");
  }
}

export interface IncomingRing {
  callId: string;
  roomId: string;
  caller: Callee;
}

/**
 * An incoming direct call in this browser. It rings until answered, declined, cancelled
 * (the caller's end push or the room going), answered on another device (the push, or this
 * browser's claim losing), or the ring timer. [device]: this browser's claim id
 * (`web:<token hash>`); [userHasPhone]: a missed ring is then logged by the phone, not here.
 */
export class IncomingCall extends WebCall {
  readonly callId: string;
  readonly roomId: string;

  constructor(
    deps: CallDeps,
    ring: IncomingRing,
    private device: () => Promise<string>,
    private userHasPhone: () => Promise<boolean>,
  ) {
    super(deps, ring.caller, false);
    this.callId = ring.callId;
    this.roomId = ring.roomId;
  }

  private unwatch: (() => void) | null = null;
  /** This browser holds the call's claim (it answered first). */
  private claimed = false;

  /** The claim sent on Answer, while it is out. */
  private claiming: Promise<boolean> | null = null;

  protected async endsHereOnly(reason: EndReason) {
    if (reason !== "failed" && reason !== "timeout") return false;
    // A failure while the claim is out: whether this browser now holds the call decides it.
    await this.claiming?.catch(() => false);
    return !this.claimed;
  }

  /**
   * Shows the ring (ringtone and the ring timer) and watches the room while it rings: the
   * room going means the caller gave up; a claim by another device means it was answered
   * there (the push says so too, but the room is quicker).
   */
  ring() {
    this.say(`incoming from ${this.peer.uid.slice(0, 6)}`);
    this.dispatch({ kind: "incoming" });
    this.deps.tone?.start();
    this.say("ringtone on");
    // Ready before Answer: the claim then does not wait for the push token.
    this.device().catch(() => {});
    // Also the caller-facing details the end push carries (read once, cached).
    this.backend.me().catch(() => {});
    let seen = false;
    this.unwatch = onSnapshot(
      doc(this.deps.db, "room", this.roomId),
      (snap) => {
        if (this.state.phase !== "ringing") return;
        if (!snap.exists()) {
          // The push can beat the room: only a room seen and then gone is a cancel.
          if (seen) {
            this.say("room deleted while ringing: the caller gave up");
            this.dispatch({ kind: "remoteEnded" });
          }
          return;
        }
        seen = true;
        const by = snap.data().answeredBy as { uid?: string; device?: string; declined?: boolean } | undefined;
        if (by && typeof by === "object") {
          const declined = by.declined === true;
          this.say(`room ${declined ? "declined" : "claimed"} by ${by.device === "phone" ? "the phone" : "another browser"} while ringing`);
          this.dispatch({ kind: declined ? "declinedElsewhere" : "answeredElsewhere" });
        }
      },
      (e) => this.say(`room watch failed: ${e.code ?? e}`),
    );
  }

  protected stopWatching() {
    this.unwatch?.();
    this.unwatch = null;
  }

  /** Answers: claim, then the busy flag; the callee's P2P side (it answers the caller's offer). */
  async accept(): Promise<"ok" | StartFailure | "not ringing"> {
    if (this.state.phase !== "ringing") return "not ringing";
    // This browser's own claim must not read as another device's.
    this.stopWatching();
    this.dispatch({ kind: "accept" });
    // The claim goes out at once, beside the microphone (which a phone can take 2 s to open):
    // the user's other devices stop sooner. The transport waits for it before it answers.
    const claim = (async () => {
      const device = await this.device();
      const won = await this.backend.claim(this.roomId, { device, notificationId: this.callId, callerId: this.peer.uid });
      this.claimed = won;
      this.say(won ? `call claimed for this browser` : "another device answered first: not answering");
      // Busy only once the call is this browser's: a lost claim leaves the flag to the device
      // that won (it marks the same room), and a refused one leaves no stale flag behind.
      if (won) this.backend.markBusy(this.roomId).catch((e) => this.say(`markBusy failed: ${e?.code ?? e}`));
      return won;
    })();
    claim.catch(() => {}); // the transport reports it
    this.claiming = claim;
    this.makeTransport(false, () => claim);
    return (await this.startTransport()) ?? "ok";
  }

  /**
   * Declines. While it rings, the call is claimed first, as declined: the backend then stops
   * the user's other devices ("declined on another device": no missed call there), as one
   * decline should; the end deletes the room, so the caller hears "Not answered".
   */
  async decline() {
    if (this.state.phase === "ringing") {
      this.stopWatching();
      try {
        const device = await this.device();
        const won = await Promise.race([
          this.backend.claim(this.roomId, { device, notificationId: this.callId, callerId: this.peer.uid, declined: true }),
          // A phone's browser can take a few seconds to reach Firestore.
          new Promise<boolean>((_, no) => setTimeout(() => no(new Error("timed out")), 4000)),
        ]);
        if (!won) {
          this.say("decline: another device answered first");
          return this.dispatch({ kind: "answeredElsewhere" });
        }
        this.say("decline: claimed, the other devices stop");
      } catch (e) {
        this.say(`decline: claim failed (${e instanceof Error ? e.message : e}); declining anyway`);
      }
    }
    this.dispatch({ kind: "decline" });
  }

  /** The end push: the caller cancelled (or ended), or another device of this user answered or declined. */
  remoteEnd(elsewhere: "answered" | "declined" | null) {
    this.dispatch(
      elsewhere === "answered" ? { kind: "answeredElsewhere" } : elsewhere === "declined" ? { kind: "declinedElsewhere" } : { kind: "remoteEnded" },
    );
  }

  protected logsMissed() {
    return this.userHasPhone().then((p) => !p, () => true);
  }
}
