import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Timestamp } from "firebase/firestore";
import { busyNow, calleeFromDoc, callLogDocs, directCallData, dndNow, fcmRequest, voipCancel, voipRing } from "@/lib/calls/call-backend";
import { endText, eventOf, initialState, ownsTheCall, reduce, signalsRemote, startFailure, statusText, type CallEvent, type CallState } from "@/lib/calls/coordinator";
import { createRingtone, GESTURES, RINGBACK, RINGTONE } from "@/lib/calls/ringback";
import { sha256Hex } from "@/lib/calls/web-push";
import { heartbeatVerdict } from "@/lib/calls/heartbeat";
import { turnFrom } from "@/lib/calls/ice-servers";
import { candidateDoc, decideRoom, iceUfrag, newProgress, roomDocFrom } from "@/lib/calls/room-protocol";

const FIXTURES = path.join(__dirname, "fixtures/calls");
const SOURCE = path.join(__dirname, "../../operator/contract/fixtures");
const PHONE = ["direct_call_ring.fcm.json", "direct_call_end.fcm.json", "direct_call_ring.voip.json", "direct_call_cancel.voip.json"];
const fixture = (n: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, n), "utf8"));

const offer = { type: "offer", sdp: "v=0 offer-1" };
const answer = { type: "answer", sdp: "v=0 answer-1" };

describe("decideRoom (room_protocol.dart cases)", () => {
  it("callee: waits for the room, answers the offer once, then nothing", () => {
    const p = newProgress();
    expect(decideRoom(roomDocFrom(false, undefined), p, false)).toEqual({ kind: "waitForRoom" });
    expect(decideRoom(roomDocFrom(true, {}), p, false)).toEqual({ kind: "nothingNew" });
    expect(decideRoom(roomDocFrom(true, { offer }), p, false)).toEqual({ kind: "answerOffer", offer, restart: false });
    p.appliedRemoteSdp = offer.sdp;
    expect(decideRoom(roomDocFrom(true, { offer, answer }), p, false)).toEqual({ kind: "nothingNew" });
  });

  it("callee: answers each restart offer once", () => {
    const p = { ...newProgress(), seenRoom: true, appliedRemoteSdp: offer.sdp };
    const restart = { type: "offer", sdp: "v=0 offer-2" };
    expect(decideRoom(roomDocFrom(true, { offer: restart, iceRestart: true }), p, false)).toEqual({ kind: "answerOffer", offer: restart, restart: true });
    p.appliedRemoteSdp = restart.sdp;
    expect(decideRoom(roomDocFrom(true, { offer: restart, iceRestart: true }), p, false)).toEqual({ kind: "nothingNew" });
    // A new offer without iceRestart is not answered again.
    expect(decideRoom(roomDocFrom(true, { offer }), p, false)).toEqual({ kind: "nothingNew" });
  });

  it("caller: applies the answer once; a restart answer only while a restart is pending", () => {
    const p = newProgress();
    expect(decideRoom(roomDocFrom(true, { offer }), p, true)).toEqual({ kind: "nothingNew" });
    expect(decideRoom(roomDocFrom(true, { offer, answer }), p, true)).toEqual({ kind: "applyAnswer", answer, restart: false });
    p.appliedRemoteSdp = answer.sdp;
    expect(decideRoom(roomDocFrom(true, { offer, answer }), p, true)).toEqual({ kind: "nothingNew" });
    const answer2 = { type: "answer", sdp: "v=0 answer-2" };
    expect(decideRoom(roomDocFrom(true, { answer: answer2 }), p, true)).toEqual({ kind: "nothingNew" });
    p.restartPending = true;
    p.answerBeforeRestart = answer.sdp;
    expect(decideRoom(roomDocFrom(true, { answer }), p, true)).toEqual({ kind: "nothingNew" });
    expect(decideRoom(roomDocFrom(true, { answer: answer2 }), p, true)).toEqual({ kind: "applyAnswer", answer: answer2, restart: true });
  });

  it("the room going after it existed ends the call; before, it is waited for", () => {
    const p = newProgress();
    expect(decideRoom(roomDocFrom(false, undefined), p, true)).toEqual({ kind: "waitForRoom" });
    decideRoom(roomDocFrom(true, { offer }), p, true);
    expect(decideRoom(roomDocFrom(false, undefined), p, true)).toEqual({ kind: "roomGone" });
  });

  it("ignores malformed descriptions", () => {
    expect(roomDocFrom(true, { offer: { sdp: 1 }, answer: "x", iceRestart: "yes" })).toEqual({ exists: true, offer: undefined, answer: undefined, iceRestart: false });
  });

  it("reads the ICE ufrag and stores candidates as the app does", () => {
    expect(iceUfrag("v=0\r\na=ice-ufrag:AbC1\r\n")).toBe("AbC1");
    expect(iceUfrag(undefined)).toBeNull();
    expect(candidateDoc({ candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host", sdpMid: "0", sdpMLineIndex: 0 })).toEqual({
      candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
  });
});

describe("heartbeat", () => {
  const o = { staleAfterMs: 12_000, staleWhileDownMs: 45_000, mediaUp: false };
  it("a partner whose document went has left", () => {
    expect(heartbeatVerdict(new Map([["b", 0]]), new Set(["a"]), 1000, o)).toEqual({ kind: "left" });
  });
  it("stale while the media is up only stalls", () => {
    expect(heartbeatVerdict(new Map([["b", 0]]), null, 20_000, { ...o, mediaUp: true }).kind).toBe("stalled");
  });
  it("stale with the media down: waits through the window, then lost", () => {
    expect(heartbeatVerdict(new Map([["b", 0]]), null, 20_000, o).kind).toBe("stalled");
    expect(heartbeatVerdict(new Map([["b", 0]]), null, 46_000, o)).toEqual({ kind: "lost", ageMs: 46_000 });
  });
  it("fresh is ok", () => {
    expect(heartbeatVerdict(new Map([["b", 0]]), new Set(["b"]), 3000, o)).toEqual({ kind: "ok" });
  });
});

describe("TURN credentials", () => {
  it("takes the server's answer", () => {
    expect(turnFrom({ urls: ["turn:h:3478"], username: "u", password: "p", ttl: 600 })).toEqual({
      server: { urls: ["turn:h:3478"], username: "u", credential: "p" },
      ttlSeconds: 600,
    });
  });
  it("refuses an unusable one", () => {
    expect(turnFrom({ urls: [], username: "u", password: "p" })).toBeNull();
    expect(turnFrom({ urls: ["turn:h"], username: "u" })).toBeNull();
    expect(turnFrom(null)).toBeNull();
  });
});

describe("call pushes (contract fixtures)", () => {
  it.skipIf(!fs.existsSync(SOURCE))("copies match the operator repo", () => {
    for (const n of PHONE) expect(fixture(n)).toEqual(JSON.parse(fs.readFileSync(path.join(SOURCE, n), "utf8")));
  });

  const ring = () => {
    const d = fixture("direct_call_ring.fcm.json").request.data.data;
    return directCallData({
      callerId: d.userId,
      callerName: d.name,
      callerUsername: d.username,
      callerImageUrl: d.imageUrl,
      callAction: "join",
      callId: d.notificationId,
      roomId: d.webrtcRoomId,
      sentAt: 1_800_000_000_000,
    });
  };
  const withTs = (o: Record<string, unknown>) => ({ ...o, timestamp: "1800000000000" });

  it("the FCM ring request is the fixture's", () => {
    const f = fixture("direct_call_ring.fcm.json").request;
    expect(fcmRequest(ring(), "callee-uid")).toEqual({ data: { ...f.data, data: withTs(f.data.data) } });
  });

  it("the FCM end request is the fixture's", () => {
    const f = fixture("direct_call_end.fcm.json").request;
    const d = { ...ring(), callAction: "end" };
    const got = fcmRequest(d, f.data.targetUid);
    expect(got.data.data).toEqual(withTs(f.data.data));
    expect(got).toEqual({ data: { ...f.data, data: withTs(f.data.data) } });
  });

  it("the VoIP ring is the fixture's, without the caller's own token", () => {
    const { fcmToken, ...want } = fixture("direct_call_ring.voip.json").payload;
    expect(fcmToken).toBeDefined();
    expect(voipRing(ring())).toEqual(withTs(want));
  });

  it("the VoIP cancel is the fixture's", () => {
    expect(voipCancel(ring())).toEqual(withTs(fixture("direct_call_cancel.voip.json").payload));
  });

  it("a ring for a callback carries its text", () => {
    expect(directCallData({ callerId: "a", callerName: "A", callAction: "join", callId: "c", roomId: "r", sentAt: 1, ringText: "A is calling you back" }).ringText).toBe(
      "A is calling you back",
    );
  });
});

describe("callee checks", () => {
  const now = 1_800_000_000_000;
  it("busy: in a call under 15 min, or freshly queued", () => {
    expect(busyNow({ inCall: true, callStartedAt: Timestamp.fromMillis(now - 60_000) }, now)).toBe(true);
    expect(busyNow({ inCall: true, callStartedAt: Timestamp.fromMillis(now - 16 * 60_000) }, now)).toBe(false);
    expect(busyNow({ inCall: true }, now)).toBe(false);
    expect(busyNow({ inAutoQueue: true, inAutoQueueAt: now - 60_000 }, now)).toBe(true);
    expect(busyNow({ inAutoQueue: true, inAutoQueueAt: now - 6 * 60_000 }, now)).toBe(false);
  });
  it("Do Not Disturb until dndUntil", () => {
    expect(dndNow({ dndUntil: Timestamp.fromMillis(now + 1000) }, now)).toBe(true);
    expect(dndNow({ dndUntil: Timestamp.fromMillis(now - 1000), dndOption: "allDay" }, now)).toBe(false);
    expect(dndNow({}, now)).toBe(false);
  });
  it("a callee's name, and VoIP only for a non-Android phone with a VoIP token", () => {
    expect(calleeFromDoc("u", { name: " ", username: "ann" }).name).toBe("ann");
    expect(calleeFromDoc("u", {}).name).toBe("Unknown");
    expect(calleeFromDoc("u", { platform: "ios", hasVoipToken: true }).hasVoip).toBe(true);
    expect(calleeFromDoc("u", { platform: "android", voipToken: "v" }).hasVoip).toBe(false);
    expect(calleeFromDoc("u", { platform: "ios" }).hasVoip).toBe(false);
  });
});

describe("call log", () => {
  const base = { callId: "c", roomId: "r", peerId: "b", peerName: "Bea", outgoing: true, startedAt: 1_000_000, endedAt: 1_065_500, log: ["x", "y"] };
  const me = { uid: "a", name: "Ann", username: "ann" };
  it("a connected outgoing call is completed, the caller is the initiator", () => {
    const d = callLogDocs({ ...base, connectedAt: 1_004_000 }, me);
    expect(d.id).toBe("r");
    expect(d.history).toMatchObject({ callerId: "a", calleeId: "b", callerName: "Ann", calleeName: "Bea", duration: 65, status: "completed" });
    expect(d.log).toMatchObject({ status: "completed", source: "direct", connected: true, durationSeconds: 65 });
    expect(d.logSides).toEqual({
      "initiator.userId": "a",
      "initiator.name": "Ann",
      "initiator.username": "ann",
      "initiator.debugLog": "x\ny",
      "receiver.userId": "b",
      "receiver.name": "Bea",
    });
    expect(d.metrics).toMatchObject({ outcome: "accepted", setupMs: 4000, connected: true });
    expect(d.metricsSide).toEqual({ "metrics.a.direction": "outgoing", "metrics.a.platform": "web", "metrics.a.wasConnected": true });
  });
  it("an unanswered outgoing call is cancelled / missed", () => {
    const d = callLogDocs({ ...base, connectedAt: null }, me);
    expect(d.history.status).toBe("cancelled");
    expect(d.metrics.outcome).toBe("missed");
    expect("connectedAt" in d.metrics).toBe(false);
  });
});

describe("outgoing call state machine (engine.dart)", () => {
  const run = (events: CallEvent[]) => {
    let s: CallState = initialState();
    const effects = [];
    for (const e of events) {
      const r = reduce(s, e);
      s = r.state;
      effects.push(...r.effects);
    }
    return { s, effects };
  };

  it("dial → answered → connected, with the app's timers", () => {
    const { s, effects } = run([{ kind: "dial" }, { kind: "remoteAnswered" }, { kind: "mediaConnected" }]);
    expect(s).toEqual({ phase: "connected", wasConnected: true, outgoing: true });
    expect(effects).toEqual([
      { kind: "start", timer: "dial" },
      { kind: "cancel", timer: "dial" },
      { kind: "start", timer: "connect" },
      { kind: "cancel", timer: "connect" },
    ]);
    expect(statusText(s)).toBe("Connected");
  });

  it("no answer: the dial timer ends it as a timeout, 'No answer'", () => {
    const { s, effects } = run([{ kind: "dial" }, { kind: "timerFired", timer: "dial" }, { kind: "teardownDone" }]);
    expect(effects).toContainEqual({ kind: "teardown", reason: "timeout" });
    expect(s.phase).toBe("ended");
    expect(statusText(s)).toBe("No answer");
  });

  it("declined (room deleted) before connecting: 'Not answered'", () => {
    const { s } = run([{ kind: "dial" }, { kind: "remoteEnded" }, { kind: "teardownDone" }]);
    expect(endText(s)).toBe("Not answered");
  });

  it("the other side hangs up after connecting: no reason shown", () => {
    const { s } = run([{ kind: "dial" }, { kind: "remoteAnswered" }, { kind: "mediaConnected" }, { kind: "remoteEnded" }, { kind: "teardownDone" }]);
    expect(endText(s)).toBeNull();
    expect(statusText(s)).toBe("Call ended");
  });

  it("lost and back within the window; lost too long is a failed call", () => {
    const up = [{ kind: "dial" }, { kind: "remoteAnswered" }, { kind: "mediaConnected" }] as CallEvent[];
    const back = run([...up, { kind: "mediaLost" }, { kind: "mediaConnected" }]);
    expect(back.s.phase).toBe("connected");
    expect(back.effects.slice(-2)).toEqual([{ kind: "start", timer: "reconnect" }, { kind: "cancel", timer: "reconnect" }]);
    const gone = run([...up, { kind: "mediaLost" }, { kind: "timerFired", timer: "reconnect" }, { kind: "teardownDone" }]);
    expect(statusText(gone.s)).toBe("Call failed");
  });

  it("media up before the answer: connects when the answer arrives, leaving no connect timer", () => {
    const { s, effects } = run([{ kind: "dial" }, { kind: "mediaConnected" }, { kind: "remoteAnswered" }]);
    expect(s.phase).toBe("connected");
    expect(s.wasConnected).toBe(true);
    expect(effects).not.toContainEqual({ kind: "start", timer: "connect" });
  });

  it("media lost again before the answer: waits for it as before", () => {
    const { s } = run([{ kind: "dial" }, { kind: "mediaConnected" }, { kind: "mediaLost" }, { kind: "remoteAnswered" }]);
    expect(s.phase).toBe("connecting");
  });

  it("stale timers, double ends and late events are ignored", () => {
    const { s, effects } = run([
      { kind: "dial" },
      { kind: "remoteAnswered" },
      { kind: "timerFired", timer: "dial" },
      { kind: "hangup" },
      { kind: "hangup" },
      { kind: "mediaConnected" },
    ]);
    expect(s).toMatchObject({ phase: "ending", endReason: "localHangup" });
    expect(effects.filter((e) => e.kind === "teardown")).toHaveLength(1);
    expect(effects.filter((e) => e.kind === "ignored")).toHaveLength(3);
  });

  it("tells the other side only when it did not end the call itself", () => {
    expect(signalsRemote("localHangup")).toBe(true);
    expect(signalsRemote("timeout")).toBe(true);
    expect(signalsRemote("failed")).toBe(true);
    expect(signalsRemote("remoteHangup")).toBe(false);
  });

  it("maps the transport's reports as the app does", () => {
    expect(eventOf("answered")).toEqual({ kind: "remoteAnswered" });
    expect(eventOf("restored")).toEqual({ kind: "mediaConnected" });
    expect(eventOf("peerLost")).toEqual({ kind: "failed", why: "partner heartbeat lost" });
    expect(eventOf("ready")).toEqual({ kind: "transportReady" });
    expect(eventOf("answeredElsewhere")).toEqual({ kind: "answeredElsewhere" });
  });
});

describe("People and Call back", () => {
  it("lists contacts in contactIds order, skips anyone gone, marks favourites", async () => {
    const { peopleInOrder, called } = await import("@/lib/calls/people");
    const docs = new Map<string, Record<string, unknown>>([
      ["b", { name: "Bea" }],
      ["a", { username: "ann" }],
    ]);
    const p = peopleInOrder(["a", "gone", "b"], ["b"], docs);
    expect(p.map((x) => x.id)).toEqual(["a", "b"]);
    expect(p[1].favourite).toBe(true);
    expect(called(p[0])).toBe("ann");
    expect(called({}, "User")).toBe("User");
  });

  it("a direct call in the history knows who to call back; a group call does not", async () => {
    const { callsFromHistory } = await import("@/lib/dashboard-data");
    const at = Timestamp.fromMillis(1_800_000_000_000);
    const views = callsFromHistory("me", [
      { id: "1", data: { callId: "c1", callerId: "me", calleeId: "bea", calleeName: "Bea", participants: ["me", "bea"], startedAt: at, status: "cancelled" } },
      { id: "2", data: { callId: "c2", callerId: "ann", calleeId: "me", callerName: "Ann", participants: ["me", "ann"], startedAt: at, status: "missed" } },
      { id: "3", data: { callId: "c3", callerId: "me", participants: ["me", ""], startedAt: at, status: "completed" } },
    ]);
    expect(views.map((v) => v.peerId)).toEqual(["bea", "ann", undefined]);
  });
});

describe("incoming call state machine (engine.dart, WEB-CALL-2)", () => {
  const run = (events: CallEvent[]) => {
    let s: CallState = initialState(false);
    const effects = [];
    for (const e of events) {
      const r = reduce(s, e);
      s = r.state;
      effects.push(...r.effects);
    }
    return { s, effects };
  };

  it("ring → answer → ready → connected, with the app's timers and words", () => {
    const ringing = run([{ kind: "incoming" }]);
    expect(statusText(ringing.s)).toBe("Incoming call");
    const { s, effects } = run([{ kind: "incoming" }, { kind: "accept" }, { kind: "transportReady" }, { kind: "mediaConnected" }]);
    expect(s).toEqual({ phase: "connected", wasConnected: true, outgoing: false });
    expect(effects).toEqual([
      { kind: "start", timer: "ring" },
      { kind: "cancel", timer: "ring" },
      { kind: "start", timer: "prepare" },
      { kind: "cancel", timer: "prepare" },
      { kind: "start", timer: "connect" },
      { kind: "cancel", timer: "connect" },
    ]);
  });

  it("media up before the answer is written: the transport's repeated report connects (phone browsers)", () => {
    // The early report is ignored; p2p-transport gives it again straight after "ready".
    const { s } = run([{ kind: "incoming" }, { kind: "accept" }, { kind: "mediaConnected" }, { kind: "transportReady" }, { kind: "mediaConnected" }]);
    expect(s.phase).toBe("connected");
  });

  it("decline while ringing is a decline and tells the caller; after answering it is a hangup", () => {
    const d = run([{ kind: "incoming" }, { kind: "decline" }]);
    expect(d.s.endReason).toBe("declined");
    expect(signalsRemote("declined")).toBe(true);
    expect(statusText(run([{ kind: "incoming" }, { kind: "decline" }, { kind: "teardownDone" }]).s)).toBe("Declined");
    expect(run([{ kind: "incoming" }, { kind: "accept" }, { kind: "hangup" }]).s.endReason).toBe("localHangup");
  });

  it("the caller gives up, or the ring times out: missed, nothing pushed back", () => {
    expect(run([{ kind: "incoming" }, { kind: "remoteEnded" }]).s.endReason).toBe("missed");
    expect(run([{ kind: "incoming" }, { kind: "timerFired", timer: "ring" }]).s.endReason).toBe("missed");
    expect(signalsRemote("missed")).toBe(false);
  });

  it("answered on another device: stops, says so, and leaves the call to that device", () => {
    for (const before of [[{ kind: "incoming" }], [{ kind: "incoming" }, { kind: "accept" }]] as CallEvent[][]) {
      const { s } = run([...before, { kind: "answeredElsewhere" }, { kind: "teardownDone" }]);
      expect(s.endReason).toBe("answeredElsewhere");
      expect(statusText(s)).toBe("Answered on another device");
    }
    expect(signalsRemote("answeredElsewhere")).toBe(false);
    expect(ownsTheCall("answeredElsewhere")).toBe(false);
    expect(ownsTheCall("declined")).toBe(true);
  });

  it("declined on another device: not missed, tells no one, owns nothing, says so", () => {
    const { s } = run([{ kind: "incoming" }, { kind: "declinedElsewhere" }, { kind: "teardownDone" }]);
    expect(s.endReason).toBe("declinedElsewhere");
    expect(endText(s)).toBe("Declined on another device");
    expect(signalsRemote("declinedElsewhere")).toBe(false);
    expect(ownsTheCall("declinedElsewhere")).toBe(false);
  });

  it("accept only while ringing; a late ring timer is ignored", () => {
    const { s, effects } = run([{ kind: "incoming" }, { kind: "accept" }, { kind: "accept" }, { kind: "timerFired", timer: "ring" }]);
    expect(s.phase).toBe("preparing");
    expect(effects.filter((e) => e.kind === "ignored")).toHaveLength(2);
  });

  it("an answered call that never connects fails ('Call failed'), not 'No answer'", () => {
    const { s } = run([{ kind: "incoming" }, { kind: "accept" }, { kind: "timerFired", timer: "prepare" }, { kind: "teardownDone" }]);
    expect(statusText(s)).toBe("Call failed");
  });

  it("the claim id is the backend's token hash (sha256 hex)", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("a ringtone the browser holds back starts on the first click, and stops listening after", async () => {
    const listeners = new Map<string, () => void>();
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = { window: g.window, AudioContext: g.AudioContext };
    let resumed = 0;
    class FakeContext {
      state = "suspended";
      currentTime = 0;
      destination = {};
      resume() {
        resumed++;
        this.state = "running";
        return Promise.resolve();
      }
      close() {
        return Promise.resolve();
      }
      createGain() {
        return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
      }
      createOscillator() {
        return { frequency: {}, connect() {}, start() {}, stop() {} };
      }
    }
    g.window = { addEventListener: (k: string, f: () => void) => listeners.set(k, f), removeEventListener: (k: string) => listeners.delete(k) };
    g.AudioContext = FakeContext;
    try {
      let audible = 0;
      const tone = createRingtone(() => audible++);
      tone.start();
      expect(tone.blocked()).toBe(true);
      expect([...listeners.keys()].sort()).toEqual([...GESTURES].sort());
      listeners.get("pointerdown")!();
      await Promise.resolve();
      await Promise.resolve();
      expect(resumed).toBe(1);
      expect(tone.blocked()).toBe(false);
      expect(listeners.size).toBe(0);
      expect(audible).toBe(1);
      tone.stop();
    } finally {
      g.window = saved.window;
      g.AudioContext = saved.AudioContext;
    }
  });

  it("a microphone in use by another app is told apart from a refused one", () => {
    const err = (name: string) => Object.assign(new Error("x"), { name });
    expect(startFailure(err("NotAllowedError"))).toBe("microphone");
    expect(startFailure(err("NotFoundError"))).toBe("microphone");
    expect(startFailure(err("NotReadableError"))).toBe("microphoneBusy");
    expect(startFailure(err("TypeError"))).toBe("transport");
    expect(startFailure("nope")).toBe("transport");
  });

  it("the ringtone is not the ringback", () => {
    expect(RINGTONE.freqs).not.toEqual(RINGBACK.freqs);
    expect(RINGTONE.gain).toBeGreaterThan(RINGBACK.gain);
  });
});
