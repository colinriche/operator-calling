// The P2P signalling protocol in `room/{roomId}`, as the phone app speaks it (operator repo:
// packages/operator_next/lib/calls/transport/room_protocol.dart), so a browser and a phone
// can call each other:
//
//   caller: set {offer, createdAt}; add its candidates to `callerCandidates`; apply the
//           `answer` once; on ICE restart write {offer, iceRestart: true, restartTimestamp}
//           and apply the next answer, then delete `iceRestart`.
//   callee: wait for the room; apply the offer once, write {answer}; add its candidates to
//           `calleeCandidates`; answer each restart offer.
//   either: the room being deleted after it existed ends the call.
//
// decideRoom is the pure part: what to do with one room snapshot. Keep it in step with Dart.

export interface Sdp {
  type: string;
  sdp: string;
}

export interface RoomDoc {
  exists: boolean;
  offer?: Sdp;
  answer?: Sdp;
  iceRestart: boolean;
}

const sdpOf = (v: unknown): Sdp | undefined => {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  return typeof o.sdp === "string" && typeof o.type === "string" ? { sdp: o.sdp, type: o.type } : undefined;
};

export function roomDocFrom(exists: boolean, data: Record<string, unknown> | undefined): RoomDoc {
  return { exists, offer: sdpOf(data?.offer), answer: sdpOf(data?.answer), iceRestart: data?.iceRestart === true };
}

/** What the transport has done so far with the room (mutated by decideRoom, as in Dart). */
export interface RoomProgress {
  seenRoom: boolean;
  /** SDP of the last remote description applied (offer for the callee, answer for the caller). */
  appliedRemoteSdp?: string;
  /** Caller: an ICE restart offer is out, waiting for its answer. */
  restartPending: boolean;
  /** Caller: SDP of the answer that was current when the restart offer went out. */
  answerBeforeRestart?: string;
}

export const newProgress = (): RoomProgress => ({ seenRoom: false, restartPending: false });

export type RoomAction =
  | { kind: "waitForRoom" }
  | { kind: "roomGone" }
  | { kind: "answerOffer"; offer: Sdp; restart: boolean }
  | { kind: "applyAnswer"; answer: Sdp; restart: boolean }
  | { kind: "nothingNew" };

export function decideRoom(doc: RoomDoc, p: RoomProgress, initiator: boolean): RoomAction {
  if (!doc.exists) return p.seenRoom ? { kind: "roomGone" } : { kind: "waitForRoom" };
  p.seenRoom = true;
  if (initiator) {
    const a = doc.answer;
    if (!a) return { kind: "nothingNew" };
    if (p.appliedRemoteSdp === undefined) return { kind: "applyAnswer", answer: a, restart: false };
    // A restart answer is a new answer that is not the one from before the restart.
    if (p.restartPending && a.sdp !== p.appliedRemoteSdp && a.sdp !== p.answerBeforeRestart) {
      return { kind: "applyAnswer", answer: a, restart: true };
    }
    return { kind: "nothingNew" };
  }
  const o = doc.offer;
  if (!o) return { kind: "nothingNew" };
  if (p.appliedRemoteSdp === undefined) return { kind: "answerOffer", offer: o, restart: false };
  // Answer each restart offer once (by its SDP), so the two sides do not loop.
  if (doc.iceRestart && o.sdp !== p.appliedRemoteSdp) return { kind: "answerOffer", offer: o, restart: true };
  return { kind: "nothingNew" };
}

/** The `a=ice-ufrag:` of an SDP: it changes on a real ICE restart. */
export function iceUfrag(sdp: string | undefined | null): string | null {
  const m = sdp ? /a=ice-ufrag:(\S+)/.exec(sdp) : null;
  return m ? m[1] : null;
}

/** A candidate as the phone app stores it (flutter_webrtc RTCIceCandidate.toMap). */
export function candidateDoc(c: RTCIceCandidateInit): { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } {
  return { candidate: c.candidate ?? "", sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null };
}
