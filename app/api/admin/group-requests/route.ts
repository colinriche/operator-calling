import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getAdminServices } from "@/lib/firebase-admin";
import { sortGroupRequests, toGroupRequestView } from "@/lib/group-requests";

// GET /api/admin/group-requests - "Start a group" requests (super admin only).
export async function GET(req: NextRequest) {
  const caller = await requireAdmin(req, { superAdminOnly: true });
  if (!caller) return NextResponse.json({ error: "Super admin only" }, { status: 403 });
  const { db } = getAdminServices();
  const snap = await db.collection("group_admin_requests").orderBy("createdAt", "desc").limit(200).get();
  const requests = sortGroupRequests(snap.docs.map((d) => toGroupRequestView(d.id, d.data())));
  return NextResponse.json({ requests });
}
