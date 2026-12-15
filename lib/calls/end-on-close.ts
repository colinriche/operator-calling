// A browser tab closed mid-call. The page's own hang-up is a chain of network steps that a
// closing page does not finish, so it leaves the user's busy flag set (callers then hear
// "busy" for up to 15 minutes) and the room alive (the other side sits on "Reconnecting…").
// The page therefore also sends one small beacon with a fresh sign-in token; the server ends
// the call from its side. Pure decisions live here so they are tested without Firebase.

export interface EndOnCloseInput {
  uid: string;
  roomId: string;
  callId: string;
  /** The signed-in user's own record (currentCallId), or null when it does not exist. */
  user: { currentCallId?: unknown } | null;
  /** The room, or null when it is already gone. */
  room: { participants?: unknown; [k: string]: unknown } | null;
}

export interface EndOnClosePlan {
  /** Clear this user's inCall / currentCallId / callStartedAt. */
  clearBusy: boolean;
  /** Delete the room (the other side ends the moment it goes). */
  deleteRoom: boolean;
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;

export function validIds(roomId: unknown, callId: unknown): boolean {
  return typeof roomId === "string" && ID.test(roomId) && typeof callId === "string" && ID.test(callId);
}

/**
 * Only the user's own call: the busy flag is cleared when it names this call, and the room is
 * deleted when the user's record names it (both sides' busy flag holds the room id) or the
 * room lists the user as a participant. A beacon for anyone else's call does nothing. The
 * room itself carries no caller/callee fields to check, which is why the user's own record is
 * the evidence.
 */
export function planEndOnClose(i: EndOnCloseInput): EndOnClosePlan {
  const current = i.user?.currentCallId;
  const mine = current === i.roomId || current === i.callId;
  const parts = Array.isArray(i.room?.participants) ? (i.room!.participants as unknown[]) : [];
  const inRoom = parts.includes(i.uid);
  return { clearBusy: mine, deleteRoom: i.room !== null && (mine || inRoom) };
}

/**
 * A busy flag whose call room is gone is stale (the call ended without clearing it). Only
 * trusted once the call is past a short grace so a call that is just starting is never freed.
 */
export const STALE_ROOM_GRACE_MS = 30_000;
export function staleBecauseRoomGone(d: Record<string, unknown>, roomExists: boolean, startedMs: number | null, now: number): boolean {
  if (roomExists) return false;
  if (d.inCall !== true || typeof d.currentCallId !== "string" || !d.currentCallId) return false;
  return startedMs !== null && now - startedMs >= STALE_ROOM_GRACE_MS;
}
