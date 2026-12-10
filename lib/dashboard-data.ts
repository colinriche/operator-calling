// The website dashboard's calls, notifications and groups, built from what the app
// writes (it is the app that places calls):
//   callHistory          one row per call per side: participants, callerId/calleeId,
//                        callerName/calleeName, startedAt, duration (s), status
//                        (completed | missed | cancelled). Auto (random) pairs are
//                        never logged here, so a partner is never named.
//   scheduledGroupCalls  participantIds, scheduledAt, status, label, creatorName
//   callbackQueue        callerId asks targetUserId to call back; status pending...
//   friendRequests       senderId → receiverId, senderName, status pending...
//   group_invites        inviterId → inviteeId, groupName, status (no inviter name)
//   groups               memberIds, members map, createdBy
import { roleOf } from "./group-admin";

export type CallStatus = "upcoming" | "pending" | "completed" | "missed" | "cancelled";
export type CallKind = "Call" | "Callback request" | "Group";

export interface DashboardCallView {
  id: string;
  name: string;
  dateLabel: string;
  durationLabel: string | null;
  durationMinutes: number | null;
  type: CallKind;
  status: CallStatus;
  sortAt: Date;
  /** The other person on a direct call (for Call back); absent for group calls and requests. */
  peerId?: string;
}

export interface DashboardNotificationView {
  id: string;
  text: string;
  timeLabel: string;
  read: boolean;
  icon: string;
  createdAt: Date;
}

export interface DashboardGroupView {
  id: string;
  name: string;
  members: number;
  role: "Admin" | "Moderator" | "Member";
  status: "active" | "pending" | "banned";
}

export interface DashboardStats {
  callsThisWeek: number;
  hoursTalking: number;
  groups: number;
  pendingCallbacks: number;
}

export type Row = { id: string; data: Record<string, unknown> };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function toDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (value && typeof value === "object" && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate();
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

export function formatCallDate(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} sec`;
  return `${Math.round(seconds / 60)} min`;
}

/**
 * One view per call. Both sides write a callHistory row for the same callId; they
 * are merged: completed if either side connected, otherwise missed (they called
 * you) or cancelled (you called; nobody answered), as the app's Recent shows it.
 */
export function callsFromHistory(uid: string, rows: Row[]): DashboardCallView[] {
  const byCall = new Map<string, Row[]>();
  for (const row of rows) {
    const key = str(row.data.callId) || row.id;
    byCall.set(key, [...(byCall.get(key) ?? []), row]);
  }
  const views: DashboardCallView[] = [];
  for (const [callId, group] of byCall) {
    const d = group[0].data;
    const outgoing = d.callerId === uid;
    // The app logs a group call with no peer: participants [me, ""] and the other
    // side named "Group Call". It is a group call, not a missed call from a contact.
    const isGroup = Array.isArray(d.participants) && (d.participants as unknown[]).some((p) => p === "");
    const name = isGroup ? "Group call" : str(outgoing ? d.calleeName : d.callerName) || "Contact";
    const startedAt = group.map((r) => toDate(r.data.startedAt)).find(Boolean) ?? new Date(0);
    const connected = group.some((r) => r.data.status === "completed");
    const seconds = Math.max(0, ...group.map((r) => num(r.data.duration) ?? 0));
    views.push({
      id: `call-${callId}`,
      name,
      dateLabel: formatCallDate(startedAt),
      durationLabel: connected && seconds > 0 ? formatDuration(seconds) : null,
      durationMinutes: connected ? seconds / 60 : null,
      type: isGroup ? "Group" : "Call",
      status: connected ? "completed" : outgoing ? "cancelled" : "missed",
      sortAt: startedAt,
      ...(!isGroup && str(outgoing ? d.calleeId : d.callerId) ? { peerId: str(outgoing ? d.calleeId : d.callerId) } : {}),
    });
  }
  return views;
}

export function callsFromScheduledGroupCalls(rows: Row[], now: Date): DashboardCallView[] {
  return rows.map(({ id, data }) => {
    const at = toDate(data.scheduledAt) ?? new Date(0);
    const s = str(data.status);
    const status: CallStatus =
      s === "completed" ? "completed"
      : s === "missed" ? "missed"
      : s === "cancelled" ? "cancelled"
      : s === "ringing" || s === "active" ? "upcoming"
      : at > now ? "upcoming" : "missed";
    const minutes = num(data.durationMinutes);
    return {
      id: `group-${id}`,
      name: str(data.label) || str(data.groupName) || (str(data.creatorName) ? `Group call by ${str(data.creatorName)}` : "Group call"),
      dateLabel: formatCallDate(at),
      durationLabel: minutes ? `${minutes} min` : null,
      durationMinutes: null, // booked length, not time talked
      type: "Group",
      status,
      sortAt: at,
    };
  });
}

export function callsFromCallbacks(rows: Row[]): DashboardCallView[] {
  return rows.map(({ id, data }) => {
    const at = toDate(data.createdAt) ?? new Date(0);
    const s = str(data.status);
    return {
      id: `callback-${id}`,
      name: str(data.callerName) || "Callback request",
      dateLabel: formatCallDate(at),
      durationLabel: null,
      durationMinutes: null,
      type: "Callback request",
      status: s === "pending" ? "pending" : s === "cancelled" || s === "expired" ? "cancelled" : "completed",
      sortAt: at,
    };
  });
}

export function relativeTime(date: Date, now = Date.now()): string {
  const rtf = new Intl.RelativeTimeFormat("en-GB", { numeric: "auto" });
  const seconds = Math.round((date.getTime() - now) / 1000);
  if (Math.abs(seconds) < 60) return rtf.format(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, "hour");
  return rtf.format(Math.round(hours / 24), "day");
}

/** Things waiting for this person: contact requests, group invites, callback asks. */
export function notificationsFrom(
  requests: Row[],
  invites: Row[],
  callbacks: Row[],
  now = Date.now()
): DashboardNotificationView[] {
  const make = (id: string, text: string, icon: string, at: unknown): DashboardNotificationView => {
    const createdAt = toDate(at) ?? new Date(0);
    return { id, text, icon, read: false, createdAt, timeLabel: relativeTime(createdAt, now) };
  };
  return [
    ...requests.map(({ id, data }) =>
      make(`req-${id}`, `${str(data.senderName) || "Someone"} wants to add you as a contact`, "👤", data.createdAt)),
    ...invites.map(({ id, data }) =>
      make(`inv-${id}`, str(data.inviterName)
        ? `${str(data.inviterName)} invited you to ${str(data.groupName) || "a group"}`
        : `You're invited to ${str(data.groupName) || "a group"}`, "👥", data.createdAt)),
    ...callbacks
      .filter(({ data }) => data.status === "pending")
      .map(({ id, data }) => make(`cb-${id}`, `${str(data.callerName) || "Someone"} asked you to call them back`, "📞", data.createdAt)),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export function groupsFrom(uid: string, groups: Row[]): DashboardGroupView[] {
  return groups
    .map(({ id, data }) => {
      const role = roleOf(uid, data);
      return {
        id,
        name: str(data.name) || "Unnamed group",
        members: Array.isArray(data.memberIds) ? data.memberIds.length : 0,
        role: role === "admin" ? "Admin" : role === "moderator" ? "Moderator" : "Member",
        status: "active",
      } satisfies DashboardGroupView;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function startOfWeek(now: Date): Date {
  const date = new Date(now);
  const day = date.getDay();
  date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
  date.setHours(0, 0, 0, 0);
  return date;
}

export function statsFrom(calls: DashboardCallView[], groups: DashboardGroupView[], now = new Date()): DashboardStats {
  const weekStart = startOfWeek(now);
  return {
    callsThisWeek: calls.filter((c) => c.type !== "Callback request" && c.sortAt >= weekStart && c.sortAt <= now && c.status === "completed").length,
    hoursTalking: calls.reduce((sum, c) => sum + (c.durationMinutes ?? 0), 0) / 60,
    groups: groups.filter((g) => g.status === "active").length,
    pendingCallbacks: calls.filter((c) => c.type === "Callback request" && c.status === "pending").length,
  };
}
