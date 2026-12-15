// The backend steps around a direct call, as the phone app does them (call_repository.dart):
// the checks before calling (moderation, busy, Do Not Disturb), the ring and end pushes, the
// busy flags, the room clean-up and the call logs. Payload builders are pure and tested
// against the contract fixtures; keep them in step with the Dart.

import {
  addDoc,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type Firestore,
} from "firebase/firestore";
import { functionsBaseUrl } from "./session";
import { staleBecauseRoomGone } from "./end-on-close";

export interface Callee {
  uid: string;
  name: string;
  username?: string;
  imageUrl?: string;
  hasVoip: boolean;
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);

export function calleeFromDoc(uid: string, d: Record<string, unknown>): Callee {
  const name = typeof d.name === "string" && d.name.trim() ? d.name : (str(d.username) ?? "Unknown");
  return {
    uid,
    name,
    username: str(d.username),
    imageUrl: str(d.imageUrl),
    hasVoip: d.platform !== "android" && (d.hasVoipToken === true || !!str(d.voipToken)),
  };
}

/** A Firestore Timestamp, Date or millis as millis (null when absent). */
export function millisOf(v: unknown): number | null {
  if (v instanceof Timestamp) return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  if (v && typeof (v as { toMillis?: unknown }).toMillis === "function") return (v as { toMillis(): number }).toMillis();
  return null;
}

/** The app's busyNow: a fresh auto-queue entry (< 5 min) or inCall started < 15 min ago. */
export function busyNow(d: Record<string, unknown>, now: number): boolean {
  const queuedAt = millisOf(d.inAutoQueueAt);
  if (d.inAutoQueue === true && queuedAt !== null && now - queuedAt < 5 * 60_000) return true;
  const started = millisOf(d.callStartedAt);
  return d.inCall === true && started !== null && now - started < 15 * 60_000;
}

/** Do Not Disturb: a dndUntil still in the future. */
export function dndNow(d: Record<string, unknown>, now: number): boolean {
  const until = millisOf(d.dndUntil);
  return until !== null && until > now;
}

export type CallStart =
  | { status: "ok"; callee: Callee }
  | { status: "notAllowed"; message?: string; code?: string }
  | { status: "busy" }
  | { status: "doNotDisturb" }
  | { status: "invalid"; message?: string };

/** The direct-call FCM data (CallPush.directCall). */
export function directCallData(o: {
  callerId: string;
  callerName: string;
  callerUsername?: string;
  callerImageUrl?: string;
  callAction: "join" | "end";
  callId: string;
  roomId: string;
  sentAt: number;
  ringText?: string;
}): Record<string, string> {
  return {
    userId: o.callerId,
    ...(o.ringText !== undefined ? { ringText: o.ringText } : {}),
    name: o.callerName,
    ...(o.callerUsername !== undefined ? { username: o.callerUsername } : {}),
    ...(o.callerImageUrl !== undefined ? { imageUrl: o.callerImageUrl } : {}),
    callType: "audio",
    callAction: o.callAction,
    notificationId: o.callId,
    webrtcRoomId: o.roomId,
    timestamp: String(o.sentAt),
  };
}

/** The sendFcmMessage body for a direct-call push (fixture direct_call_*.fcm `request`). */
export function fcmRequest(data: Record<string, string>, targetUid: string) {
  return {
    data: {
      token: "",
      targetUid,
      data,
      android: { priority: "high", ttl: "30s", direct_boot_ok: true },
      apns: {
        headers: { "apns-priority": "10", "apns-push-type": "alert" },
        payload: {
          aps: {
            alert: { title: "Incoming Call", body: `${data.name || "Someone"} is calling you` },
            sound: "default",
            "content-available": 1,
          },
        },
      },
    },
  };
}

/** The VoIP ring payload (fixture direct_call_ring.voip). */
export function voipRing(p: Record<string, string>): Record<string, string> {
  return {
    callId: p.notificationId ?? "",
    callerName: p.name || "Incoming Call",
    handle: p.username ? p.username : p.name || "Incoming Call",
    callerHandle: p.username ?? "",
    caller_id: p.username ?? p.name ?? "",
    callType: p.callType ?? "audio",
    name: p.name || "Incoming Call",
    username: p.username ?? "",
    type: "",
    notificationId: p.notificationId ?? "",
    webrtcRoomId: p.webrtcRoomId ?? "",
    userId: p.userId ?? "",
    callAction: p.callAction ?? "join",
    timestamp: p.timestamp ?? "",
    ...(p.ringText !== undefined ? { ringText: p.ringText } : {}),
  };
}

/** The VoIP cancel payload (fixture direct_call_cancel.voip). */
export function voipCancel(p: Record<string, string>): Record<string, string> {
  return {
    callId: p.notificationId ?? "",
    callerName: p.name || "Incoming Call",
    callerHandle: p.username ?? "",
    name: p.name ?? "",
    username: p.username ?? "",
    callType: p.callType ?? "audio",
    type: "cancel",
    notificationId: p.notificationId ?? "",
    webrtcRoomId: p.webrtcRoomId ?? "",
    userId: p.userId ?? "",
    callAction: "end",
    timestamp: p.timestamp ?? "",
  };
}

/** What the call log needs to know about an ended call. */
export interface EndedCall {
  callId: string;
  roomId: string;
  peerId: string;
  peerName: string;
  outgoing: boolean;
  startedAt: number;
  connectedAt: number | null;
  endedAt: number;
  log: string[];
}

/** callHistory, call_logs and call_metrics documents for an ended direct call (pure; tested). */
export function callLogDocs(c: EndedCall, me: { uid: string; name: string; username: string }) {
  const connected = c.connectedAt !== null;
  const secs = Math.max(0, Math.floor((c.endedAt - c.startedAt) / 1000));
  const status = connected ? "completed" : c.outgoing ? "cancelled" : "missed";
  const started = Timestamp.fromMillis(c.startedAt);
  const ended = Timestamp.fromMillis(c.endedAt);
  const id = c.roomId || c.callId;
  const mine = c.outgoing ? "initiator" : "receiver";
  const theirs = c.outgoing ? "receiver" : "initiator";
  return {
    id,
    history: {
      callId: id,
      participants: [me.uid, c.peerId],
      callerId: c.outgoing ? me.uid : c.peerId,
      calleeId: c.outgoing ? c.peerId : me.uid,
      callerName: c.outgoing ? me.name : c.peerName,
      calleeName: c.outgoing ? c.peerName : me.name,
      callType: "audio",
      startedAt: started,
      endedAt: ended,
      duration: secs,
      status,
    },
    log: {
      callId: id,
      callType: "audio",
      startedAt: started,
      endedAt: ended,
      durationSeconds: secs,
      status,
      source: "direct",
      connected,
    },
    logSides: {
      [`${mine}.userId`]: me.uid,
      [`${mine}.name`]: me.name,
      [`${mine}.username`]: me.username,
      [`${mine}.debugLog`]: c.log.join("\n"),
      [`${theirs}.userId`]: c.peerId,
      [`${theirs}.name`]: c.peerName,
    },
    metrics: {
      callId: id,
      callType: "audio",
      source: "direct",
      startedAt: started,
      ...(connected ? { connectedAt: Timestamp.fromMillis(c.connectedAt!) } : {}),
      endedAt: ended,
      durationSeconds: secs,
      ...(connected ? { setupMs: Math.min(3_600_000, Math.max(0, c.connectedAt! - c.startedAt)), connected: true } : {}),
      outcome: connected ? "accepted" : c.outgoing ? "missed" : "failed",
    },
    metricsSide: {
      [`metrics.${me.uid}.direction`]: c.outgoing ? "outgoing" : "incoming",
      [`metrics.${me.uid}.platform`]: "web",
      [`metrics.${me.uid}.wasConnected`]: connected,
    },
  };
}

export class CallBackend {
  private meCache?: Record<string, unknown>;

  constructor(
    private db: Firestore,
    private myUid: string,
    private idToken: () => Promise<string>,
    private log: (s: string) => void,
  ) {}

  private async post(fn: string, body: unknown) {
    const r = await fetch(`${functionsBaseUrl()}/${fn}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.idToken()}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
  }

  async me(): Promise<Record<string, unknown>> {
    if (this.meCache) return this.meCache;
    const d = (await getDoc(doc(this.db, "user", this.myUid))).data() ?? {};
    return (this.meCache = { ...d, userId: this.myUid });
  }

  /** The app's Contacts "Call" checks, in the same order. */
  async check(uid: string, now = Date.now()): Promise<CallStart> {
    if (!uid || uid === this.myUid) return { status: "invalid" };
    const snap = await getDoc(doc(this.db, "user", uid));
    const d = snap.data();
    if (!snap.exists() || !d) return { status: "invalid", message: "unknown user" };
    try {
      const r = await this.post("sendFcmMessage", { action: "checkCall", userId: uid });
      if (r.status === 200 && r.body.allowed !== true) {
        return { status: "notAllowed", message: str(r.body.message), code: str(r.body.code) };
      }
    } catch (e) {
      this.log(`checkCall failed (${e instanceof Error ? e.name : e}): going ahead, as the app`);
    }
    if (busyNow(d, now) && !(await this.busyFlagIsStale(d, now))) return { status: "busy" };
    if (dndNow(d, now)) return { status: "doNotDisturb" };
    return { status: "ok", callee: calleeFromDoc(uid, d) };
  }

  /**
   * An inCall flag whose room no longer exists is left over from a call that ended without
   * clearing it (a closed tab, a crash): not busy. Any doubt (a read that fails, a call that
   * only just started, an auto-queue flag) keeps the old answer, busy.
   */
  private async busyFlagIsStale(d: Record<string, unknown>, now: number): Promise<boolean> {
    if (d.inAutoQueue === true) return false;
    const room = typeof d.currentCallId === "string" ? d.currentCallId : "";
    if (!room) return false;
    try {
      const exists = (await getDoc(doc(this.db, "room", room))).exists();
      const stale = staleBecauseRoomGone(d, exists, millisOf(d.callStartedAt), now);
      if (stale) this.log("busy flag is stale (its room is gone): treating the user as free");
      return stale;
    } catch {
      return false;
    }
  }

  private async push(callee: Callee, callAction: "join" | "end", callId: string, roomId: string) {
    const me = await this.me();
    return directCallData({
      callerId: this.myUid,
      callerName: str(me.name) ?? "",
      callerUsername: typeof me.username === "string" ? me.username : undefined,
      callerImageUrl: typeof me.imageUrl === "string" ? me.imageUrl : undefined,
      callAction,
      callId,
      roomId,
      sentAt: Date.now(),
    });
  }

  /** Rings [callee]: VoIP first for an iPhone, else (or if that fails) FCM. True when sent. */
  async ring(callee: Callee, callId: string, roomId: string): Promise<boolean> {
    const data = await this.push(callee, "join", callId, roomId);
    if (callee.hasVoip) {
      const r = await this.post("sendVoipPush", { voipToken: "", targetUid: callee.uid, payload: voipRing(data) });
      if (r.status === 200) return true;
      this.log(`VoIP ring failed (HTTP ${r.status}): FCM instead, as the app`);
    }
    const r = await this.post("sendFcmMessage", fcmRequest(data, callee.uid));
    if (r.status !== 200) this.log(`ring push HTTP ${r.status}`);
    return r.status === 200;
  }

  /**
   * The end push to the other person; a VoIP cancel too when this side called and the call
   * never connected (their iPhone may still ring). A callee never sends a VoIP cancel.
   */
  async signalEnd(peer: Callee, callId: string, roomId: string, how: { connected: boolean; outgoing: boolean }): Promise<void> {
    const data = await this.push(peer, "end", callId, roomId);
    const cancel = peer.hasVoip && how.outgoing && !how.connected;
    if (peer.hasVoip && how.outgoing) this.log(`end push: VoIP cancel ${cancel ? "sent (never connected)" : "not needed"}`);
    if (cancel) {
      const r = await this.post("sendVoipPush", { voipToken: "", targetUid: peer.uid, payload: voipCancel(data) });
      if (r.status !== 200) this.log(`VoIP cancel HTTP ${r.status}`);
    }
    const r = await this.post("sendFcmMessage", fcmRequest(data, peer.uid));
    if (r.status !== 200) throw new Error(`end push HTTP ${r.status}`);
  }

  /**
   * Claims an incoming call for this browser before answering (WEB-CALL-2): the user's phone
   * and browsers may all ring and the first claim wins. True when this device holds the claim
   * (now or already); false when another device does. The rules allow the claim once.
   */
  async claim(roomId: string, c: { device: string; notificationId: string; callerId: string; declined?: boolean }): Promise<boolean> {
    const ref = doc(this.db, "room", roomId);
    const t0 = Date.now();
    const won = await claimWhenRoomExists({
      // One write, no read first: the rules keep a claim once written (firestore.rules
      // answerClaimKept), so a second device's write is refused. A one-write transaction
      // commits at once (a plain update waits for the write stream; slow on a phone).
      write: () =>
        runTransaction(this.db, async (tx) => {
          tx.update(ref, {
            // A decline claims too, marked: the other devices stop as declined elsewhere.
            answeredBy: {
              uid: this.myUid, device: c.device, at: serverTimestamp(), notificationId: c.notificationId, callerId: c.callerId,
              ...(c.declined ? { declined: true } : {}),
            },
          });
        }),
      read: async () => {
        const snap = await getDoc(ref);
        return { exists: snap.exists(), by: snap.data()?.answeredBy as ClaimHolder | undefined };
      },
      roomAppears: (ms) => roomAppears(ref, ms),
      mine: (by) => by.uid === this.myUid && by.device === c.device,
      log: (s) => this.log(s),
    });
    if (won) this.log(`claim written (${Date.now() - t0} ms)`);
    return won;
  }

  /** Clears this user's busy flag for [roomId] only (a browser that stopped before it took the call). */
  async releaseBusy(callId: string, roomId: string): Promise<void> {
    const ref = doc(this.db, "user", this.myUid);
    const current = (await getDoc(ref)).data()?.currentCallId;
    if (current === roomId || current === callId) await updateDoc(ref, { inCall: false, currentCallId: null, callStartedAt: null });
  }

  /** Whether this user has a phone that rings (it then logs a missed call, not the browser). */
  async hasPhone(): Promise<boolean> {
    const me = await this.me();
    return me.hasPushToken === true;
  }

  async markBusy(roomId: string): Promise<void> {
    await updateDoc(doc(this.db, "user", this.myUid), { inCall: true, currentCallId: roomId, callStartedAt: serverTimestamp() });
  }

  /** Clears the busy flag (unless another call took it) and deletes the room. */
  async release(callId: string, roomId: string): Promise<void> {
    const busy = (async () => {
      const ref = doc(this.db, "user", this.myUid);
      const current = (await getDoc(ref)).data()?.currentCallId;
      if (current == null || current === roomId || current === callId) {
        await updateDoc(ref, { inCall: false, currentCallId: null, callStartedAt: null });
      }
    })();
    const room = (async () => {
      if (!roomId) return;
      // The room first: the other side ends the moment it goes. Its candidates after (a
      // subcollection outlives its parent document), in parallel.
      const ref = doc(this.db, "room", roomId);
      const t0 = Date.now();
      // A one-write transaction commits at once; a plain delete waits for the write stream,
      // which a call that never connected has not opened yet (about 2 s after a decline).
      await runTransaction(this.db, async (tx) => {
        tx.delete(ref);
      });
      this.log(`room deleted (${Date.now() - t0} ms)`);
      const subs = await Promise.all(["callerCandidates", "calleeCandidates"].map((sub) => getDocs(collection(ref, sub))));
      await Promise.all(subs.flatMap((q) => q.docs.map((d) => deleteDoc(d.ref))));
    })();
    await Promise.all([busy, room]);
  }

  async writeCallLog(c: EndedCall): Promise<void> {
    if (!c.peerId) return;
    const me = await this.me();
    const docs = callLogDocs(c, { uid: this.myUid, name: str(me.name) ?? "", username: str(me.username) ?? "" });
    await addDoc(collection(this.db, "callHistory"), docs.history);
    const logRef = doc(this.db, "call_logs", docs.id);
    await setDoc(
      logRef,
      { ...docs.log, loggedAt: serverTimestamp(), participantIds: arrayUnion(this.myUid, c.peerId) },
      { merge: true },
    );
    await updateDoc(logRef, docs.logSides);
    const mRef = doc(this.db, "call_metrics", docs.id);
    await setDoc(
      mRef,
      { ...docs.metrics, participantIds: arrayUnion(this.myUid, c.peerId), loggedAt: serverTimestamp() },
      { merge: true },
    );
    await updateDoc(mRef, docs.metricsSide);
  }
}

type ClaimHolder = { uid?: string; device?: string };

/** How long an answer waits for a room the caller has not written yet. */
export const CLAIM_ROOM_WAIT_MS = 15000;

/**
 * Claims a call's room for this device. The ring push can beat the caller's room: a caller's
 * browser writes it only once its microphone is open, after a permission prompt the first
 * time. The rules refuse a write to a room that is not there (permission-denied, as for a
 * claim already taken), so a refusal with no room waits for the room, then tries once more.
 * True: this device holds the claim. False: another device answered first. Throws "room gone"
 * when the room went, or never came.
 */
export async function claimWhenRoomExists(d: {
  write: () => Promise<unknown>;
  read: () => Promise<{ exists: boolean; by?: ClaimHolder }>;
  roomAppears: (ms: number) => Promise<boolean>;
  mine: (by: ClaimHolder) => boolean;
  log?: (s: string) => void;
  waitMs?: number;
}): Promise<boolean> {
  for (let waited = false; ; waited = true) {
    try {
      await d.write();
      return true;
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "not-found") throw new Error("room gone");
      if (code !== "permission-denied") throw e;
    }
    // Refused: a claim is there already (ours, from an earlier try that did land, or another
    // device's), or the room is not there.
    const r = await d.read();
    if (r.exists) return !!r.by && d.mine(r.by);
    if (waited) throw new Error("room gone");
    d.log?.("claim: the room is not there yet, waiting for the caller");
    if (!(await d.roomAppears(d.waitMs ?? CLAIM_ROOM_WAIT_MS))) throw new Error("room gone: the caller never wrote it");
  }
}

function roomAppears(ref: ReturnType<typeof doc>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let stop: (() => void) | null = null;
    const done = (v: boolean) => {
      clearTimeout(timer);
      stop?.();
      stop = null;
      resolve(v);
    };
    const timer = setTimeout(() => done(false), ms);
    stop = onSnapshot(ref, (snap) => snap.exists() && done(true), () => done(false));
  });
}
