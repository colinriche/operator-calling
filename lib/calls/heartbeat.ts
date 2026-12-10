// Peer liveness for a 1:1 P2P call, as the phone app does it (heartbeat.dart): each side
// writes call_heartbeats/{roomId}/members/{uid} every 3 s once connected and deletes it when
// it leaves. A partner whose document disappears has hung up; one whose heartbeat is older
// than 12 s has gone (crashed, closed the tab), unless the call's own connection is still up.

import { collection, deleteDoc, doc, onSnapshot, serverTimestamp, setDoc, type Firestore, type Timestamp } from "firebase/firestore";

export interface HeartbeatOptions {
  db: Firestore;
  roomId: string;
  myUid: string;
  onPartnerLeft: () => void;
  onPartnerLost: (ageMs: number) => void;
  /** The call's own connection is up: a stale heartbeat then only means a slow Firestore. */
  mediaUp?: () => boolean;
  intervalMs?: number;
  checkEveryMs?: number;
  staleAfterMs?: number;
  /** With the connection down: how stale before giving up (longer than the reconnect window). */
  staleWhileDownMs?: number;
  log?: (s: string) => void;
  now?: () => number;
}

/** What the heartbeat check decides from the partners' last beats (pure; tested). */
export function heartbeatVerdict(
  lastSeen: Map<string, number>,
  present: Set<string> | null,
  now: number,
  o: { staleAfterMs: number; staleWhileDownMs: number; mediaUp: boolean },
): { kind: "ok" } | { kind: "left" } | { kind: "lost"; ageMs: number } | { kind: "stalled"; ageMs: number } {
  if (present) for (const uid of lastSeen.keys()) if (!present.has(uid)) return { kind: "left" };
  for (const at of lastSeen.values()) {
    const age = now - at;
    if (age > o.staleAfterMs) {
      if (o.mediaUp) return { kind: "stalled", ageMs: age };
      if (age > o.staleWhileDownMs) return { kind: "lost", ageMs: age };
      return { kind: "stalled", ageMs: age };
    }
  }
  return { kind: "ok" };
}

export class Heartbeat {
  private beatTimer?: ReturnType<typeof setInterval>;
  private checkTimer?: ReturnType<typeof setInterval>;
  private unwatch?: () => void;
  private lastSeen = new Map<string, number>();
  private fired = false;
  private running = false;
  private stalled = false;

  constructor(private o: HeartbeatOptions) {}

  private get ref() {
    return doc(this.o.db, "call_heartbeats", this.o.roomId, "members", this.o.myUid);
  }

  start() {
    if (this.running) return;
    this.running = true;
    const now = this.o.now ?? Date.now;
    const beat = () => {
      const t0 = now();
      setDoc(this.ref, { userId: this.o.myUid, lastSeen: serverTimestamp() }).then(
        () => {
          const ms = now() - t0;
          if (ms > 2000) this.o.log?.(`heartbeat write took ${ms} ms`);
        },
        (e) => this.o.log?.(`heartbeat write failed: ${e?.code ?? e}`),
      );
    };
    beat();
    this.beatTimer = setInterval(beat, this.o.intervalMs ?? 3000);
    this.unwatch = onSnapshot(
      collection(this.o.db, "call_heartbeats", this.o.roomId, "members"),
      (snap) => {
        if (this.fired) return;
        const present = new Set(snap.docs.map((d) => d.id));
        for (const d of snap.docs) {
          const at = d.data().lastSeen as Timestamp | null | undefined;
          if (d.id !== this.o.myUid && at && typeof at.toMillis === "function") this.lastSeen.set(d.id, at.toMillis());
        }
        if (heartbeatVerdict(this.lastSeen, present, now(), { staleAfterMs: Infinity, staleWhileDownMs: Infinity, mediaUp: true }).kind === "left") {
          this.fire(() => this.o.onPartnerLeft());
        }
      },
      () => {},
    );
    this.checkTimer = setInterval(() => {
      if (this.fired) return;
      const v = heartbeatVerdict(this.lastSeen, null, now(), {
        staleAfterMs: this.o.staleAfterMs ?? 12_000,
        staleWhileDownMs: this.o.staleWhileDownMs ?? this.o.staleAfterMs ?? 12_000,
        mediaUp: this.o.mediaUp?.() === true,
      });
      if (v.kind === "lost") return this.fire(() => this.o.onPartnerLost(v.ageMs));
      if (v.kind === "stalled") {
        if (!this.stalled) this.o.log?.(`partner heartbeat ${Math.round(v.ageMs / 1000)} s old: waiting`);
        this.stalled = true;
      } else if (this.stalled) {
        this.stalled = false;
        this.o.log?.("partner heartbeat back");
      }
    }, this.o.checkEveryMs ?? 4000);
  }

  private fire(f: () => void) {
    if (this.fired) return;
    this.fired = true;
    this.stopTimers();
    f();
  }

  private stopTimers() {
    clearInterval(this.beatTimer);
    clearInterval(this.checkTimer);
    this.unwatch?.();
    this.unwatch = undefined;
  }

  /** Stops and removes this side's document (the partner sees "left"); waits at most 2 s. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.stopTimers();
    await Promise.race([deleteDoc(this.ref).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
  }
}
