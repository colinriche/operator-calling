import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { requireAdmin } from "@/lib/admin-auth";
import { getAdminServices } from "@/lib/firebase-admin";
import { groupFromRequest, resolveRequester, toGroupRequestView } from "@/lib/group-requests";

// PATCH /api/admin/group-requests/[id]  { action: "approve" | "deny" }  (super admin only)
// Approve makes the group, public, with the requester as creator (so /admin is theirs).
// A requester with no account yet stays pending (409) until they sign up.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const caller = await requireAdmin(req, { superAdminOnly: true });
  if (!caller) return NextResponse.json({ error: "Super admin only" }, { status: 403 });
  const { id } = await params;
  let body: { action?: string };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid body" }, { status: 400 }); }
  if (body.action !== "approve" && body.action !== "deny") {
    return NextResponse.json({ error: "action must be approve or deny" }, { status: 400 });
  }

  const { db, adminAuth } = getAdminServices();
  const ref = db.collection("group_admin_requests").doc(id);
  const snap = await ref.get();
  if (!snap.exists) return NextResponse.json({ error: "Request not found" }, { status: 404 });
  const r = toGroupRequestView(snap.id, snap.data() ?? {});
  if (r.status !== "pending") return NextResponse.json({ error: "This request has already been reviewed." }, { status: 409 });

  const resolved = { resolvedAt: FieldValue.serverTimestamp(), resolvedBy: caller.uid };
  if (body.action === "deny") {
    await ref.update({ status: "denied", ...resolved });
    return NextResponse.json({ success: true });
  }

  const owner = await resolveRequester(db, adminAuth, r);
  if (!owner) {
    return NextResponse.json(
      { error: `No account uses ${r.requesterEmail} yet. Ask them to sign up with it, then approve.` },
      { status: 409 }
    );
  }
  const g = groupFromRequest(r, owner);
  const groupRef = db.collection("groups").doc();
  await db.runTransaction(async (tx) => {
    const again = await tx.get(ref);
    if ((again.data() ?? {}).status !== "pending") throw new Error("reviewed");
    tx.set(groupRef, {
      ...g,
      members: { [owner.uid]: { ...g.members[owner.uid], joinedAt: FieldValue.serverTimestamp() } },
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.set(db.collection("memberships").doc(`${groupRef.id}_${owner.uid}`), {
      groupId: groupRef.id, userId: owner.uid, name: owner.name, username: owner.username,
      role: "admin", status: "active", joinedAt: FieldValue.serverTimestamp(), via: "group_request",
    });
    tx.update(ref, { status: "approved", groupId: groupRef.id, requesterUid: owner.uid, ...resolved });
  }).catch((e: Error) => { if (e.message !== "reviewed") throw e; });
  const after = toGroupRequestView(id, (await ref.get()).data() ?? {});
  if (after.groupId !== groupRef.id) return NextResponse.json({ error: "This request has already been reviewed." }, { status: 409 });
  return NextResponse.json({ success: true, groupId: groupRef.id, ownerUid: owner.uid });
}
