// Who manages a group, and who is in it, for the Group Admin pages.
//
// The group document is the one truth the app and the website share: `createdBy`,
// `memberIds` and the `members` map ({ uid: { name, username, joinedAt } }). Roles
// live in a separate `roles` map ({ uid: "admin" | "moderator" }) because the rules
// let only a group's managers write it; members may add people to `members`.
// The app writes only those; it never writes `memberships/{id}` (and the rules
// refuse client writes to it), so a group made or changed in the app has no
// memberships records. `memberships` is read only as an extra source of a role
// for groups the website made before roles lived in the members map.

export type GroupRole = "admin" | "moderator" | "member";

export interface GroupDoc {
  id: string;
  data: Record<string, unknown>;
}

export interface MembershipInfo {
  groupId: string;
  userId: string;
  role?: string;
  status?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function memberIdsOf(group: Record<string, unknown>): string[] {
  const ids = group.memberIds;
  return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))] : [];
}

function normalRole(value: unknown): GroupRole | null {
  return value === "admin" || value === "moderator" || value === "member" ? value : null;
}

/**
 * A member's role: the creator is always admin; otherwise the roles map, then a
 * memberships record, then member.
 */
export function roleOf(uid: string, group: Record<string, unknown>, membership?: MembershipInfo): GroupRole {
  if (group.createdBy === uid) return "admin";
  return normalRole(asRecord(group.roles)[uid]) ?? normalRole(membership?.role) ?? "member";
}

/** Admins and moderators manage a group; banned memberships never do. */
export function canManageGroup(uid: string, group: Record<string, unknown>, membership?: MembershipInfo): boolean {
  if (!memberIdsOf(group).includes(uid) && group.createdBy !== uid) return false;
  if (membership?.status === "banned") return false;
  const role = roleOf(uid, group, membership);
  return role === "admin" || role === "moderator";
}

/**
 * The group this person manages: groups they created first (oldest first, so the
 * choice is stable), then groups where they are admin, then moderator.
 */
export function pickManagedGroup(
  uid: string,
  groups: GroupDoc[],
  memberships: MembershipInfo[] = []
): { groupId: string; role: GroupRole } | null {
  const byGroup = new Map(memberships.filter((m) => m.userId === uid).map((m) => [m.groupId, m]));
  const rank = (g: GroupDoc) => (g.data.createdBy === uid ? 0 : roleOf(uid, g.data, byGroup.get(g.id)) === "admin" ? 1 : 2);
  const created = (g: GroupDoc) => {
    const at = g.data.createdAt as { toMillis?: () => number } | undefined;
    return typeof at?.toMillis === "function" ? at.toMillis() : 0;
  };
  const managed = groups
    .filter((g) => canManageGroup(uid, g.data, byGroup.get(g.id)))
    .sort((a, b) => rank(a) - rank(b) || created(a) - created(b) || a.id.localeCompare(b.id));
  if (managed.length === 0) return null;
  const g = managed[0];
  return { groupId: g.id, role: roleOf(uid, g.data, byGroup.get(g.id)) };
}

export interface GroupMember {
  uid: string;
  name: string;
  role: GroupRole;
  joinedAt: unknown;
  isCreator: boolean;
}

/** Everyone in `memberIds`, with names and join dates from the members map. */
export function membersOf(group: Record<string, unknown>, memberships: MembershipInfo[] = []): GroupMember[] {
  const map = asRecord(group.members);
  const byUser = new Map(memberships.map((m) => [m.userId, m]));
  return memberIdsOf(group).map((uid) => {
    const entry = asRecord(map[uid]);
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name : "";
    return {
      uid,
      name,
      role: roleOf(uid, group, byUser.get(uid)),
      joinedAt: entry.joinedAt ?? null,
      isCreator: group.createdBy === uid,
    };
  });
}

/**
 * Who `actor` may change: managers change others, never the creator, never
 * themselves, and a moderator never an admin.
 */
export function canChangeMember(actorRole: GroupRole, actorUid: string, target: GroupMember): boolean {
  if (target.isCreator || target.uid === actorUid) return false;
  if (actorRole === "admin") return true;
  return actorRole === "moderator" && target.role === "member";
}
