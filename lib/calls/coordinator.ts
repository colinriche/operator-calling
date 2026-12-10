// An outgoing direct call in the browser, as the phone app's engine runs it (engine.dart):
//
//   idle → dialing → connecting → connected ⇄ reconnecting → ending → ended(reason)
//
// `reduce` is pure (tested): one event in, the new state and the timers to start or cancel.
// `OutgoingCall` runs it: the checks, the ring, the P2P transport, the teardown (end push,
// busy flag and room, call log), in the app's order.

import type { Firestore } from "firebase/firestore";
import { CallBackend, type Callee } from "./call-backend";
import { iceConfiguration } from "./ice-servers";
import { P2PTransport, type TransportSignal } from "./p2p-transport";

export type Phase = "idle" | "dialing" | "connecting" | "connected" | "reconnecting" | "ending" | "ended";
export type EndReason = "localHangup" | "remoteHangup" | "timeout" | "failed";
export type Timer = "dial" | "connect" | "reconnect";

/** The app's waits (CallTimeouts). */
export const TIMEOUTS: Record<Timer, number> = { dial: 60_000, connect: 20_000, reconnect: 30_000 };

export interface CallState {
  phase: Phase;
  endReason?: EndReason;
  wasConnected: boolean;
}

export type CallEvent =
  | { kind: "dial" }
  | { kind: "remoteAnswered" }
  | { kind: "mediaConnected" }
  | { kind: "mediaLost" }
  | { kind: "hangup" }
  | { kind: "remoteEnded" }
  | { kind: "failed"; why: string }
  | { kind: "timerFired"; timer: Timer }
  | { kind: "teardownDone" };

export type Effect = { kind: "start"; timer: Timer } | { kind: "cancel"; timer: Timer } | { kind: "teardown"; reason: EndReason } | { kind: "ignored"; why: string };

export const initialState = (): CallState => ({ phase: "idle", wasConnected: false });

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
    case "remoteAnswered":
      if (s.phase !== "dialing") return ignore("not dialing");
      return { state: { ...s, phase: "connecting" }, effects: [{ kind: "cancel", timer: "dial" }, { kind: "start", timer: "connect" }] };
    case "mediaConnected":
      if (s.phase === "connected") return ignore("already connected");
      if (s.phase !== "connecting" && s.phase !== "reconnecting") return ignore(`media up while ${s.phase}`);
      return {
        state: { ...s, phase: "connected", wasConnected: true },
        effects: [{ kind: "cancel", timer: s.phase === "connecting" ? "connect" : "reconnect" }],
      };
    case "mediaLost":
      if (s.phase !== "connected") return ignore(`media lost while ${s.phase}`);
      return { state: { ...s, phase: "reconnecting" }, effects: [{ kind: "start", timer: "reconnect" }] };
    case "hangup":
      return end(s, "localHangup");
    case "remoteEnded":
      return end(s, "remoteHangup");
    case "failed":
      return end(s, "failed");
    case "timerFired": {
      const live = { dial: s.phase === "dialing", connect: s.phase === "connecting", reconnect: s.phase === "reconnecting" }[e.timer];
      if (!live) return ignore(`${e.timer} timer is stale (${s.phase})`);
      return end(s, "timeout");
    }
    case "teardownDone":
      return ignore("not ending");
  }
}

/**
 * Whether ending for [reason] tells the other side (the end push, and a VoIP cancel if never
 * connected). Not when the other side ended it (engine.dart teardownSteps): an iPhone must
 * report every VoIP push to CallKit, so a cancel after its own decline flashed the
 * incoming-call banner (CALL-07 bug 1).
 */
export const signalsRemote = (reason: EndReason) => reason !== "remoteHangup";

/** The status line, in the app's words. */
export function statusText(s: CallState): string {
  switch (s.phase) {
    case "idle":
    case "dialing":
      return "Calling…";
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
      return s.wasConnected ? "Call failed" : "No answer";
    case "failed":
      return "Call failed";
    case "remoteHangup":
      return s.wasConnected ? null : "Not answered";
    default:
      return null;
  }
}

/** The signal a transport report becomes (coordinator.dart). */
export function eventOf(sig: TransportSignal): CallEvent | null {
  switch (sig) {
    case "answered":
      return { kind: "remoteAnswered" };
    case "connected":
    case "restored":
      return { kind: "mediaConnected" };
    case "lost":
      return { kind: "mediaLost" };
    case "remoteEnded":
      return { kind: "remoteEnded" };
    case "peerLost":
      return { kind: "failed", why: "partner heartbeat lost" };
    case "ready":
      return null;
  }
}

export interface CallView {
  callId: string;
  roomId: string;
  callee: Callee;
  state: CallState;
  status: string;
  connectedAt: number | null;
  muted: boolean;
}

export interface OutgoingDeps {
  db: Firestore;
  myUid: string;
  idToken: () => Promise<string>;
  remoteAudio: HTMLAudioElement;
  onView: (v: CallView) => void;
  log?: (s: string) => void;
  /** Ringback while dialing (start/stop). */
  ringback?: { start(): void; stop(): void };
  now?: () => number;
  newId?: () => string;
  getMic?: () => Promise<MediaStream>;
}

export class OutgoingCall {
  readonly callId: string;
  readonly roomId: string;
  private state = initialState();
  private timers = new Map<Timer, ReturnType<typeof setTimeout>>();
  private transport?: P2PTransport;
  private backend: CallBackend;
  private startedAt: number;
  private connectedAt: number | null = null;
  private muted = false;
  private lines: string[] = [];
  private now: () => number;

  constructor(
    private deps: OutgoingDeps,
    readonly callee: Callee,
  ) {
    this.now = deps.now ?? Date.now;
    const id = deps.newId ?? (() => crypto.randomUUID());
    this.callId = id();
    this.roomId = id();
    this.startedAt = this.now();
    this.backend = new CallBackend(deps.db, deps.myUid, deps.idToken, (m) => this.say(`backend ${m}`));
  }

  private say(s: string) {
    const line = `${new Date(this.now()).toISOString()} ${this.callId.slice(0, 8)} ${s}`;
    this.lines.push(line);
    if (this.lines.length > 400) this.lines.shift();
    this.deps.log?.(line);
  }

  view(): CallView {
    return {
      callId: this.callId,
      roomId: this.roomId,
      callee: this.callee,
      state: this.state,
      status: statusText(this.state),
      connectedAt: this.connectedAt,
      muted: this.muted,
    };
  }

  private dispatch(e: CallEvent) {
    const before = this.state.phase;
    const { state, effects } = reduce(this.state, e);
    this.state = state;
    if (state.phase !== before) this.say(`${before} → ${state.phase} (${e.kind})`);
    if (state.phase === "connected" && this.connectedAt === null) this.connectedAt = this.now();
    if (state.phase !== "dialing") this.deps.ringback?.stop();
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

  /** Rings the callee and starts the call: "ok", or why it could not start. */
  async start(): Promise<"ok" | "microphone" | "transport" | "unreachable"> {
    this.say(`calling ${this.callee.uid.slice(0, 6)} (${this.callee.hasVoip ? "VoIP" : "FCM"})`);
    this.dispatch({ kind: "dial" });
    this.deps.ringback?.start();
    this.transport = new P2PTransport({
      db: this.deps.db,
      myUid: this.deps.myUid,
      roomId: this.roomId,
      initiator: true,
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
    this.backend.markBusy(this.roomId).catch((e) => this.say(`markBusy failed: ${e?.code ?? e}`));
    // As the app (_direct): the transport starts and the ring goes out at once; the callee
    // waits for the room ("room not there yet") if the push beats the offer.
    const transport = this.transport.start().then(
      () => null,
      (e) => {
        this.say(`transport start failed: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`);
        const why = e instanceof Error && (e.name === "NotAllowedError" || e.name === "NotFoundError") ? "microphone" : "transport";
        this.dispatch({ kind: "failed", why });
        return why as "microphone" | "transport";
      },
    );
    let rang = false;
    try {
      rang = await this.backend.ring(this.callee, this.callId, this.roomId);
      if (!rang) this.dispatch({ kind: "failed", why: "ring push refused" });
    } catch (e) {
      this.dispatch({ kind: "failed", why: `ring push failed: ${e}` });
    }
    this.say(rang ? "ring sent" : "ring not sent");
    return (await transport) ?? (rang ? "ok" : "unreachable");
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
    return this.transport?.inboundAudio() ?? Promise.resolve({ energy: 0, packets: 0, bytesSent: 0 });
  }

  private async step(name: string, f: () => Promise<void>) {
    const t0 = this.now();
    try {
      await f();
      this.say(`teardown ${name} ok (${this.now() - t0} ms)`);
    } catch (e) {
      this.say(`teardown ${name} FAILED: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async teardown(reason: EndReason) {
    this.say(`ending: ${reason}`);
    this.deps.ringback?.stop();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    const connected = this.state.wasConnected;
    await this.step("closeTransport", async () => this.transport?.close());
    // As the app (_bg): the end push, the busy flag and room, and the call log run in the
    // background, in order; the call is over for the user once the media is closed.
    const ended = this.now();
    void (async () => {
      if (signalsRemote(reason)) await this.step("signalRemote", () => this.backend.signalEnd(this.callee, this.callId, this.roomId, connected));
      await this.step("updateBackend", () => this.backend.release(this.callId, this.roomId));
      await this.step("writeCallLog", () =>
        this.backend.writeCallLog({
          callId: this.callId,
          roomId: this.roomId,
          peerId: this.callee.uid,
          peerName: this.callee.name,
          outgoing: true,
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
