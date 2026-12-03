import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminServices } from "@/lib/firebase-admin";

// ─── POST /api/invite/process ─────────────────────────────────────────────────
// Called after a new user provides their phone number following signup via an
// SMS invite link. Creates the appropriate friend request or group invite so
// the inviter-invitee relationship is established on both the website and the
// mobile app.
//
// Body: { inviterUsername: string, groupId?: string, inviteeUid: string, inviteePhone: string }
// Header: Authorization: Bearer <firebase-id-token>

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get("authorization") ?? "";
  const idToken = authHeader.replace("Bearer ", "").trim();
  if (!idToken) {
    return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  }

  let body: {
    inviterUsername?: string;
    groupId?: string;
    inviteeUid?: string;
    inviteePhone?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const { inviterUsername, groupId, inviteeUid, inviteePhone } = body;
  if (!inviterUsername || !inviteeUid) {
    return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
  }

  try {
    const { db, adminAuth } = getAdminServices();

    const decoded = await adminAuth.verifyIdToken(idToken);
    if (decoded.uid !== inviteeUid) {
      return NextResponse.json({ error: "Identity mismatch" }, { status: 403 });
    }


    // Look up inviter by username (unique, human-readable identifier). A link made
    // before they changed it carries the old one: the app keeps that reserved for
    // them (reservedUsernames/{old}.previousOwnerUid), so it still finds them.
    const inviterQuery = await db
      .collection("user")
      .where("username", "==", inviterUsername)
      .limit(1)
      .get();
    let inviterDoc = inviterQuery.docs[0];
    if (!inviterDoc && /^[A-Za-z0-9._-]{1,64}$/.test(inviterUsername)) {
      const reserved = await db.collection("reservedUsernames").doc(inviterUsername).get();
      const prev = reserved.exists ? reserved.data()?.previousOwnerUid : null;
      const prevDoc = typeof prev === "string" && prev ? await db.collection("user").doc(prev).get() : null;
      if (prevDoc?.exists) inviterDoc = prevDoc as typeof inviterDoc;
    }
    if (!inviterDoc) {
      return NextResponse.json({ error: "Inviter not found" }, { status: 404 });
    }
    const inviterUid = inviterDoc.id;
    const inviterData = inviterDoc.data();
    const inviterName: string = inviterData.name ?? inviterData.displayName ?? "Someone";

    if (inviterUid === inviteeUid) {
      return NextResponse.json({ error: "Cannot invite yourself" }, { status: 400 });
    }

    const batch = db.batch();

    if (groupId) {
      // Group invite ─────────────────────────────────────────────────────────
      const groupSnap = await db.collection("groups").doc(groupId).get();
      if (!groupSnap.exists) {
        return NextResponse.json({ error: "Group not found" }, { status: 404 });
      }
      const groupName: string | null = groupSnap.data()?.name ?? null;
      // Only a member can invite into a group: otherwise anyone could build a link
      // with their own username and any group's id, invite themselves, and the
      // invite's grant would let them join a private group.
      const groupMembers: unknown = groupSnap.data()?.memberIds;
      if (!Array.isArray(groupMembers) || !groupMembers.includes(inviterUid)) {
        return NextResponse.json({ error: "The inviter is not in this group" }, { status: 403 });
      }

      // Avoid duplicate pending invites
      const existingSnap = await db
        .collection("group_invites")
        .where("groupId", "==", groupId)
        .where("inviteeId", "==", inviteeUid)
        .where("status", "==", "pending")
        .limit(1)
        .get();

      if (existingSnap.empty) {
        batch.set(db.collection("group_invites").doc(), {
          groupId,
          groupName,
          inviterId: inviterUid,
          inviteeId: inviteeUid,
          inviteeName: null,
          inviteeUsername: null,
          status: "pending",
          createdAt: FieldValue.serverTimestamp(),
          via: "sms_link",
        });
      }
    } else {
      // Personal friend request ───────────────────────────────────────────────
      const existingFRSnap = await db
        .collection("friendRequests")
        .where("senderId", "==", inviterUid)
        .where("receiverId", "==", inviteeUid)
        .where("status", "==", "pending")
        .limit(1)
        .get();

      if (existingFRSnap.empty) {
        batch.set(db.collection("friendRequests").doc(), {
          senderId: inviterUid,
          receiverId: inviteeUid,
          senderName: inviterName,
          senderUsername: inviterUsername,
          status: "pending",
          createdAt: FieldValue.serverTimestamp(),
          via: "sms_link",
        });
      }
    }

    // No extra `invites` (phone invite) record: the invitee signed in with a
    // verified phone, which is the same account the app uses, so the request or
    // group invite above already reaches them there. A second record showed the
    // same invite twice in the app (Requests and Contacts > Pending Invites), and
    // the copy not used stayed pending after the other was accepted.

    await batch.commit();
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[invite/process]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
