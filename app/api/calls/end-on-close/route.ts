import { NextRequest, NextResponse } from "next/server";
import { getAdminDb, verifyIdToken } from "@/lib/firebase-admin";
import { planEndOnClose, validIds } from "@/lib/calls/end-on-close";

// POST /api/calls/end-on-close - a tab closed mid-call (sent with navigator.sendBeacon, so the
// body is text and the sign-in token is inside it). Ends the signed-in user's own call from
// the server: clears their busy flag and deletes the call room, which ends the other side.
// Always answers 200 with { ok }, never details: a beacon has no one to read an error.

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: { token?: unknown; roomId?: unknown; callId?: unknown };
  try {
    body = JSON.parse(await req.text());
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  if (typeof body.token !== "string" || !validIds(body.roomId, body.callId)) return NextResponse.json({ ok: false }, { status: 400 });
  const who = await verifyIdToken(body.token);
  if (!who) return NextResponse.json({ ok: false }, { status: 401 });
  const roomId = body.roomId as string;
  const callId = body.callId as string;
  try {
    const db = getAdminDb();
    const userRef = db.collection("user").doc(who.uid);
    const roomRef = db.collection("room").doc(roomId);
    const [userSnap, roomSnap] = await Promise.all([userRef.get(), roomRef.get()]);
    const plan = planEndOnClose({ uid: who.uid, roomId, callId, user: userSnap.exists ? userSnap.data() ?? null : null, room: roomSnap.exists ? roomSnap.data() ?? null : null });
    if (plan.clearBusy) await userRef.update({ inCall: false, currentCallId: null, callStartedAt: null });
    if (plan.deleteRoom) {
      await roomRef.delete();
      const subs = await Promise.all(["callerCandidates", "calleeCandidates"].map((s) => roomRef.collection(s).get()));
      await Promise.all(subs.flatMap((q) => q.docs.map((d) => d.ref.delete())));
    }
    return NextResponse.json({ ok: true, clearedBusy: plan.clearBusy, deletedRoom: plan.deleteRoom });
  } catch (err) {
    console.error("[calls/end-on-close]", (err as Error).message);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
