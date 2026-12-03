import { NextRequest, NextResponse } from "next/server";
import type { DocumentData } from "firebase-admin/firestore";
import { requireAdmin } from "@/lib/admin-auth";
import { getAdminDb } from "@/lib/firebase-admin";
import { countReports, normaliseReport, standingFromUser } from "@/lib/moderation-model";
import { summariseCallLogs, thirtyDaysBefore } from "@/lib/call-stats";

// ─── /api/admin/overview ─────────────────────────────────────────────────────
//
// Everything the super-admin dashboard used to read straight from the browser.
//
// It could not stay there. The client SDK is bound by Firestore rules, and that
// ruleset is the mobile app's - shared, changed through the main project's
// Development branch, and not ours to edit. Reads like these were denied
// outright:
//
//   • `call_logs`            - server-written call records, not client-readable
//   • `groups`               - the rule is `uid in memberIds || isAdmin()`, and
//                              Firestore rejects an unconstrained collection
//                              query it cannot prove is satisfiable. `isAdmin()`
//                              also tests `role == 'admin'` exactly, so a
//                              super_admin failed it even when signed in
//                              through the custom-token flow.
//
// They ran in one Promise.all, so a single denial took the whole page down with
// "Missing or insufficient permissions". The Admin SDK bypasses rules, which
// makes this route both the fix and the more honest boundary: the dashboard's
// data is admin-only, so it should be gated by the admin check rather than by
// whatever the app's ruleset happens to permit today.
//
// Reads the primary ("dev") project - the one the browser's client SDK talks to,
// so this route and the rest of the site keep seeing the same data. After the
// move to a single project (docs/single-project-migration.md) that is
// operator-calling and nothing here changes.

export const runtime = "nodejs";

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof (value as { toDate?: unknown }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate();
  }
  return null;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

export async function GET(req: NextRequest) {
  // The Super Admin dashboard's data: every user's name and email, report counts,
  // call statistics. Super admin only, like the page that shows it.
  const caller = await requireAdmin(req, { superAdminOnly: true });
  if (!caller) {
    return NextResponse.json({ error: "Super admin role required" }, { status: 403 });
  }

  try {
    const db = getAdminDb();
    const now = new Date();
    const [usersSnap, groupsSnap, reportsSnap, callLogsSnap] = await Promise.all([
      db.collection("user").get(),
      db.collection("groups").get(),
      db.collection("reports").get(),
      // One record per call (lib/call-stats.ts); only what the counts need.
      db.collection("call_logs").where("startedAt", ">=", thirtyDaysBefore(now)).select("startedAt", "status").get(),
    ]);

    const users = usersSnap.docs
      .map((snap) => {
        const data = snap.data() as DocumentData;
        // The standing the app itself would enforce (a lapsed suspension reads
        // as active), plus the counters the Users tab links through from.
        const standing = standingFromUser(data);
        return {
          id: snap.id,
          name: str(data.displayName, str(data.name, "Unnamed user")),
          email: str(data.email, `${snap.id}@unknown`),
          role: str(data.role, "user"),
          status: standing.status,
          warnings: standing.warnings,
          reportsReceived: standing.reportsReceived,
          reportsMade: standing.reportsMade,
          joinedAt: toDate(data.createdAt)?.toISOString() ?? null,
        };
      })
      .sort((a, b) => (b.joinedAt ?? "").localeCompare(a.joinedAt ?? ""));

    // The queue itself is /api/admin/reports; the overview only needs the badge.
    const unresolvedReports = countReports(
      reportsSnap.docs.map((snap) => normaliseReport(snap.id, snap.data()))
    ).unresolved;

    // Call activity: counts only, from the app's call records.
    const { callsToday, completedCalls30d, failedCalls30d } = summariseCallLogs(
      callLogsSnap.docs.map((snap) => {
        const data = snap.data() as DocumentData;
        return { startedAt: toDate(data.startedAt), status: str(data.status, "") };
      }),
      now
    );

    return NextResponse.json({
      users,
      unresolvedReports,
      groupsCount: groupsSnap.size,
      callsToday,
      completedCalls30d,
      failedCalls30d,
    });
  } catch (err) {
    console.error("[admin/overview GET]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
