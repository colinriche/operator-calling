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

// ---- phase 3: a ring opened from the notification (no tab was open) ----------------------------

/** How long a direct call rings (the app's ring timer): a notification older than this is stale. */
export const RING_MS = 60_000;

/** What the service worker's notification passes to the page it opens (URL query). */
export interface OpenedRing {
  callId: string;
  roomId: string;
  callerId: string;
  callerName: string;
  callerImageUrl?: string;
  sentAt: number;
  /** The notification's Answer button: answer on arrival. */
  answer: boolean;
  /** The notification's Decline button (no tab was open): decline on arrival. */
  decline: boolean;
  /** The account the browser rang for, when the worker knew it: another account must not take the call. */
  to?: string;
}

/** The page's query for [ring] (the service worker builds the same: keep in step). */
export function openedRingQuery(r: OpenedRing): string {
  const q = new URLSearchParams({ incoming: r.callId, room: r.roomId, from: r.callerId, name: r.callerName, at: String(r.sentAt) });
  if (r.callerImageUrl) q.set("img", r.callerImageUrl);
  if (r.answer) q.set("answer", "1");
  else if (r.decline) q.set("decline", "1");
  if (r.to) q.set("to", r.to);
  return q.toString();
}

/** The ring a page was opened for, or null when its query is not one. */
export function openedRingFrom(q: URLSearchParams): OpenedRing | null {
  const callId = q.get("incoming") ?? "", roomId = q.get("room") ?? "", callerId = q.get("from") ?? "";
  if (!callId || !roomId || !callerId) return null;
  const sentAt = Number(q.get("at"));
  const img = q.get("img");
  return {
    callId,
    roomId,
    callerId,
    callerName: q.get("name") || "Someone",
    ...(img && /^https:\/\//.test(img) ? { callerImageUrl: img } : {}),
    sentAt: Number.isFinite(sentAt) ? sentAt : 0,
    answer: q.get("answer") === "1",
    decline: q.get("answer") !== "1" && q.get("decline") === "1",
    ...(q.get("to") ? { to: q.get("to") as string } : {}),
  };
}

export type OpenedVerdict = "ring" | "missed" | "answeredElsewhere" | "declinedElsewhere";

/**
 * Whether a call opened from a notification still rings: its room is there, nobody has
 * claimed it, and the ring is under a minute old. A notification can outlive its call (the end
 * push lost, or opened late), so the page checks before it rings or answers.
 */
export function openedVerdict(room: Record<string, unknown> | null, sentAt: number, now: number): OpenedVerdict {
  if (!room) return "missed";
  const by = room.answeredBy as { declined?: unknown } | undefined;
  if (by && typeof by === "object") return by.declined === true ? "declinedElsewhere" : "answeredElsewhere";
  if (sentAt && now - sentAt > RING_MS) return "missed";
  return "ring";
}
