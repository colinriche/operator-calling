// Call pushes a browser receives (operator repo: contract/CONTRACT.md, fixtures *.web.json).
// The backend's fan-out sends a browser the FCM direct-call data, data only; v1 carries
// direct 1:1 calls: the ring, its end, and "answered" or "declined on another device".
// Keep in step with the app's lib/contract/push.dart (requiredPushKeys, EndReasonValue).

/** Keys every direct-call push carries (Dart: requiredPushKeys[(directCall, web)]). */
export const REQUIRED_KEYS = ["userId", "name", "callType", "callAction", "notificationId", "webrtcRoomId", "timestamp"] as const;

export const ANSWERED_ELSEWHERE = "answered_elsewhere";
export const DECLINED_ELSEWHERE = "declined_elsewhere";

export type CallPush =
  | { kind: "ring"; callId: string; roomId: string; callerId: string; callerName: string; callerUsername?: string; callerImageUrl?: string; callType: string; sentAt: number; ringText?: string }
  | { kind: "end"; callId: string; roomId: string; callerId: string; answeredElsewhere: boolean; declinedElsewhere: boolean; sentAt: number }
  | { kind: "other" };

/** Decodes the `data` of a web push. Anything that is not a complete direct-call push is "other". */
export function decodeCallPush(raw: unknown): CallPush {
  if (!raw || typeof raw !== "object") return { kind: "other" };
  const d = raw as Record<string, unknown>;
  if (Object.values(d).some((v) => typeof v !== "string")) return { kind: "other" };
  const s = d as Record<string, string>;
  if (s.type !== undefined && s.type !== "") return { kind: "other" };
  if (REQUIRED_KEYS.some((k) => !(k in s))) return { kind: "other" };
  if (!s.notificationId || !s.webrtcRoomId || !s.callAction) return { kind: "other" };
  const sentAt = Number(s.timestamp);
  const base = { callId: s.notificationId, roomId: s.webrtcRoomId, callerId: s.userId, sentAt: Number.isFinite(sentAt) ? sentAt : 0 };
  if (s.callAction === "end") return { kind: "end", ...base, answeredElsewhere: s.reason === ANSWERED_ELSEWHERE, declinedElsewhere: s.reason === DECLINED_ELSEWHERE };
  return {
    kind: "ring",
    ...base,
    callerName: s.name || s.username || "Someone",
    ...(s.username ? { callerUsername: s.username } : {}),
    ...(s.imageUrl ? { callerImageUrl: s.imageUrl } : {}),
    callType: s.callType,
    ...(s.ringText ? { ringText: s.ringText } : {}),
  };
}

/** How long a ring push is worth acting on (the push's TTL is 30 s; the app rings for 30 s). */
export const RING_FRESH_MS = 45_000;

/** A ring that is too old to show (sent before [now] - RING_FRESH_MS, or far in the future). */
export function ringIsStale(p: { sentAt: number }, now: number): boolean {
  if (!p.sentAt) return false;
  return now - p.sentAt > RING_FRESH_MS || p.sentAt - now > RING_FRESH_MS;
}
