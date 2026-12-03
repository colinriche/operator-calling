import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { verifyIdToken } from "@/lib/firebase-admin";
import { canManageGroup } from "@/lib/group-admin";
import { chunks, startOfMonth } from "@/lib/call-stats";
import { groupsDb } from "@/lib/waitlist/group-linking";

// ─── /api/groups/[id]/stats ──────────────────────────────────────────────────
//
// The Group Admin cards' call number: how many of the group's scheduled group
// calls started this month. Each start makes a `group_calls` record with its
// `scheduledCallId` (lib/call-stats.ts says why length and connection rate are
// not shown). Server side: `group_calls` is not readable by a group admin's
// client. Group managers, or site admins.

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const idToken = req.headers.get("authorization")?.replace("Bearer ", "").trim();
  if (!idToken) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  try {
    const identity = await verifyIdToken(idToken);
    if (!identity) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

    const db = groupsDb();
    const snap = await db.collection("groups").doc(id).get();
    if (!snap.exists) return NextResponse.json({ error: "Group not found" }, { status: 404 });
    const group = snap.data() ?? {};
    if (!canManageGroup(identity.uid, group) && !(await requireAdmin(req))) {
      return NextResponse.json({ error: "Only this group's admins can see its numbers." }, { status: 403 });
    }

    const scheduled = await db.collection("scheduledGroupCalls").where("groupId", "==", id).select().get();
    const since = startOfMonth(new Date());
    let groupCallsThisMonth = 0;
    for (const ids of chunks(scheduled.docs.map((d) => d.id))) {
      // By date in code: a group has few calls, and this needs no extra index.
      const started = await db.collection("group_calls").where("scheduledCallId", "in", ids).select("createdAt").get();
      for (const call of started.docs) {
        const at = call.get("createdAt") as { toDate?: () => Date } | undefined;
        if (typeof at?.toDate === "function" && at.toDate() >= since) groupCallsThisMonth += 1;
      }
    }

    return NextResponse.json({ groupCallsThisMonth, scheduledCalls: scheduled.size });
  } catch (err) {
    console.error("[groups/stats GET]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
