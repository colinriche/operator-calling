/**
 * "Start a group" requests (/groups/start → group_admin_requests). A super admin
 * approves one in /admin/super (Group requests): that makes the group, public,
 * with the requester as its creator, so they manage it in /admin. Deny closes it.
 */

import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";

export type GroupRequestStatus = "pending" | "approved" | "denied";

export interface GroupRequestView {
  id: string;
  requesterName: string;
  requesterEmail: string;
  requesterUid: string | null;
  groupName: string;
  description: string;
  location: string;
  memberEmails: string[];
  status: GroupRequestStatus;
  createdAt: string | null;
  resolvedAt: string | null;
  groupId: string | null;
}

const iso = (v: unknown): string | null => {
  const t = v as { toDate?: () => Date } | undefined;
  return typeof t?.toDate === "function" ? t.toDate().toISOString() : null;
};
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function toGroupRequestView(id: string, d: Record<string, unknown>): GroupRequestView {
  const status = d.status === "approved" || d.status === "denied" ? d.status : "pending";
  return {
    id,
    requesterName: str(d.requesterName),
    requesterEmail: str(d.requesterEmail),
    requesterUid: str(d.requesterUid) || null,
    groupName: str(d.groupName),
    description: str(d.description),
    location: str(d.location) || "global",
    memberEmails: Array.isArray(d.memberEmails) ? d.memberEmails.filter((e): e is string => typeof e === "string") : [],
    status,
    createdAt: iso(d.createdAt),
    resolvedAt: iso(d.resolvedAt),
    groupId: str(d.groupId) || null,
  };
}

/** Pending first (oldest first: who waited longest), then the rest newest first. */
export function sortGroupRequests(rows: GroupRequestView[]): GroupRequestView[] {
  const t = (r: GroupRequestView) => (r.createdAt ? Date.parse(r.createdAt) : 0);
  return [...rows].sort((a, b) =>
    a.status === "pending" && b.status !== "pending" ? -1
      : b.status === "pending" && a.status !== "pending" ? 1
        : a.status === "pending" ? t(a) - t(b) : t(b) - t(a));
}

/** The new group's document (without timestamps) for an approved request. */
export function groupFromRequest(r: GroupRequestView, owner: { uid: string; name: string; username: string }) {
  const loc = r.location && r.location !== "global" ? r.location : "";
  return {
    name: r.groupName.trim(),
    description: r.description.trim(),
    isPrivate: false,
    requiresApproval: false,
    type: "general",
    ...(loc ? { city: loc } : {}),
    createdBy: owner.uid,
    memberIds: [owner.uid],
    members: { [owner.uid]: { name: owner.name, username: owner.username, via: "group_request" } },
    roles: { [owner.uid]: "admin" },
    interests: [] as string[],
    tags: [] as string[],
    groupRequestId: r.id,
  };
}

/**
 * The requester's account: the one that sent the form when signed in, else the
 * account with that email. After linking, the website account's document is gone
 * and the phone account carries linkedWebUid: that one is used (as /api/groups/join).
 */
export async function resolveRequester(db: Firestore, adminAuth: Auth, r: GroupRequestView) {
  const profile = async (uid: string) => {
    const direct = await db.collection("user").doc(uid).get();
    if (direct.exists) return { uid, d: direct.data() ?? {} };
    const linked = await db.collection("user").where("linkedWebUid", "==", uid).limit(1).get();
    return linked.empty ? null : { uid: linked.docs[0].id, d: linked.docs[0].data() };
  };
  let found = r.requesterUid ? await profile(r.requesterUid) : null;
  if (!found && r.requesterEmail) {
    const byEmail = await db.collection("user").where("email", "==", r.requesterEmail).limit(1).get();
    if (!byEmail.empty) found = { uid: byEmail.docs[0].id, d: byEmail.docs[0].data() };
    else {
      const authUser = await adminAuth.getUserByEmail(r.requesterEmail).catch(() => null);
      if (authUser) found = await profile(authUser.uid);
    }
  }
  if (!found) return null;
  return {
    uid: found.uid,
    name: str(found.d.displayName) || str(found.d.name) || r.requesterName || "Unknown",
    username: str(found.d.username),
  };
}
