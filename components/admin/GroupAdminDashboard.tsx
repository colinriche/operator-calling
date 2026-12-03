"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { auth } from "@/lib/firebase";
import { recall, remember } from "@/lib/page-cache";
import {
  Timestamp,
  arrayRemove,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import {
  BarChart3,
  Calendar,
  Loader2,
  Phone,
  Plus,
  Settings,
  Shield,
  UserPlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { InterestsPicker } from "@/components/shared/InterestsPicker";
import { normalizeInterests } from "@/lib/group-interests";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { GroupCallsToggle } from "@/components/admin/GroupCallsToggle";
import { useAuth } from "@/hooks/useAuth";
import { useAdminRole } from "@/hooks/useAdminRole";
import { useRouter } from "next/navigation";
import {
  canChangeMember,
  membersOf,
  pickManagedGroup,
  type MembershipInfo,
} from "@/lib/group-admin";

// ─── Interfaces ───────────────────────────────────────────────────────────────

interface MemberRow {
  /** The member's uid (the group's memberIds / members map are the truth). */
  memberId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  joinedAt: Date | null;
  canManage: boolean;
}

interface PendingInviteRow {
  id: string;
  label: string;
  sentAt: Date | null;
}

interface GroupSettings {
  name: string;
  description: string;
  isPrivate: boolean;
  requiresApproval: boolean;
  interests: string[];
}

/** What Group Admin last showed, kept for the tab (lib/page-cache.ts). */
interface GroupAdminSnapshot {
  groupId: string | null;
  noGroup: boolean;
  settings: GroupSettings;
  members: MemberRow[];
  pendingInvites: PendingInviteRow[];
  callsThisMonth: number | null;
  openReports: number;
  bannedMembers: number;
}
const GROUP_ADMIN_KEY = "group-admin";

interface AppUser {
  uid: string;
  name: string;
}

interface ScheduledCallRecord {
  id: string;
  creatorId: string;
  creatorName: string;
  participantIds: string[];
  scheduledAt: Date;
  callType: string;
  status: string;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function toLocalDatetimeMin(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() + 1, 0, 0);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function formatScheduledAt(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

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

function toStringOrFallback(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function formatDate(date: Date | null): string {
  if (!date) return "unknown";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatRelativeDate(date: Date | null): string {
  if (!date) return "unknown";
  const diffMs = Date.now() - date.getTime();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffHours < 1) return "just now";
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return formatDate(date);
}

// ─── Component ────────────────────────────────────────────────────────────────

export function GroupAdminDashboard({ defaultTab = "members" }: { defaultTab?: string }) {
  const { user } = useAuth();
  // Back on a Group Admin page (Members, Moderation, Schedules, Settings each
  // mount this): start from what it last showed and refresh quietly.
  const [start] = useState(() =>
    recall<GroupAdminSnapshot>(typeof window !== "undefined" ? auth.currentUser?.uid : null, GROUP_ADMIN_KEY)
  );
  // The settings as last loaded or saved; unsaved edits are never remembered.
  const savedSettings = useRef<GroupSettings | null>(start?.settings ?? null);

  // ── Members / Settings tab state (real Firestore data) ───────────────────
  const [inviteUsername, setInviteUsername] = useState("");
  const [inviting, setInviting] = useState(false);
  const [groupName, setGroupName] = useState(start?.settings.name ?? "Your group");
  const [groupDescription, setGroupDescription] = useState(start?.settings.description ?? "");
  const [groupPrivate, setGroupPrivate] = useState(start?.settings.isPrivate ?? false);
  const [requiresApproval, setRequiresApproval] = useState(start?.settings.requiresApproval ?? false);
  const [groupInterests, setGroupInterests] = useState<string[]>(start?.settings.interests ?? []);
  // The form as it is now, for the quiet refresh: it must not overwrite edits.
  const form = useRef<GroupSettings>({ name: "", description: "", isPrivate: false, requiresApproval: false, interests: [] });
  form.current = { name: groupName, description: groupDescription, isPrivate: groupPrivate, requiresApproval, interests: groupInterests };

  const [loading, setLoading] = useState(!start);
  const [groupId, setGroupId] = useState<string | null>(start?.groupId ?? null);
  const [noGroup, setNoGroup] = useState(start?.noGroup ?? false);
  const { isAdmin, loading: adminLoading } = useAdminRole();
  const router = useRouter();

  // Only people who manage a group (its creator, admins, moderators) or platform
  // admins belong here; anyone else goes back to their dashboard.
  useEffect(() => {
    if (noGroup && !adminLoading && !isAdmin) router.replace("/dashboard");
  }, [noGroup, adminLoading, isAdmin, router]);
  const [members, setMembers] = useState<MemberRow[]>(start?.members ?? []);
  const [pendingInvites, setPendingInvites] = useState<PendingInviteRow[]>(start?.pendingInvites ?? []);
  const [callsThisMonth, setCallsThisMonth] = useState<number | null>(start?.callsThisMonth ?? null);
  const [openReports, setOpenReports] = useState(start?.openReports ?? 0);
  const [bannedMembers, setBannedMembers] = useState(start?.bannedMembers ?? 0);

  // Keep the remembered copy in step with what this page shows (role changes,
  // removals and invites included), so coming back never shows older data.
  useEffect(() => {
    if (!user || loading || !savedSettings.current) return;
    remember<GroupAdminSnapshot>(user.uid, GROUP_ADMIN_KEY, {
      groupId, noGroup, settings: savedSettings.current, members, pendingInvites, callsThisMonth, openReports, bannedMembers,
    });
  }, [user, loading, groupId, noGroup, members, pendingInvites, callsThisMonth, openReports, bannedMembers]);

  const stats = useMemo(
    () => [
      { icon: Users, label: "Total members", value: members.filter((m) => m.status === "active").length.toString() },
      { icon: BarChart3, label: "Group calls this month", value: callsThisMonth === null ? "-" : callsThisMonth.toString() },
    ],
    [callsThisMonth, members]
  );

  // ── Schedule tab state ────────────────────────────────────────────────────
  const [appUsers, setAppUsers] = useState<AppUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [scheduledCalls, setScheduledCalls] = useState<ScheduledCallRecord[]>([]);
  const [loadingCalls, setLoadingCalls] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [scheduledAt, setScheduledAt] = useState("");
  const [callType, setCallType] = useState<"audio" | "video">("audio");
  const [durationMinutes, setDurationMinutes] = useState<number | "">("");
  const [selectedUids, setSelectedUids] = useState<Set<string>>(new Set());
  const [showUser, setShowUser] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState<string | null>(null);

  // ── Load group admin data ─────────────────────────────────────────────────

  useEffect(() => {
    let cancelled = false;

    async function loadData() {
      if (!user) {
        setLoading(false);
        return;
      }

      const shown = recall<GroupAdminSnapshot>(user.uid, GROUP_ADMIN_KEY);
      if (!shown) setLoading(true);
      try {
        // Groups this person is in (the app and the website both keep memberIds),
        // plus any memberships records, which only add a role for older website groups.
        const groupsSnap = await getDocs(
          query(collection(db, "groups"), where("memberIds", "array-contains", user.uid))
        );
        const groups = groupsSnap.docs.map((docSnap) => ({
          id: docSnap.id,
          data: docSnap.data() as Record<string, unknown>,
        }));
        const toMembership = (data: Record<string, unknown>): MembershipInfo => ({
          groupId: toStringOrFallback(data.groupId, ""),
          userId: toStringOrFallback(data.userId, ""),
          role: typeof data.role === "string" ? data.role : undefined,
          status: typeof data.status === "string" ? data.status : undefined,
        });
        let myMemberships: MembershipInfo[] = [];
        try {
          const snap = await getDocs(query(collection(db, "memberships"), where("userId", "==", user.uid)));
          myMemberships = snap.docs.map((d) => toMembership(d.data() as Record<string, unknown>));
        } catch {
          // Optional: roles come from the group's members map first.
        }

        const picked = pickManagedGroup(user.uid, groups, myMemberships);
        if (!picked) {
          if (!cancelled) {
            savedSettings.current = { name: "", description: "", isPrivate: false, requiresApproval: false, interests: [] };
            setLoading(false);
            setGroupId(null);
            setNoGroup(true);
            setMembers([]);
            setPendingInvites([]);
          }
          return;
        }

        const selectedGroupId = picked.groupId;
        const groupData = groups.find((g) => g.id === selectedGroupId)?.data ?? {};

        const blockedCollections: string[] = [];

        let groupMemberships: MembershipInfo[] = [];
        try {
          const snap = await getDocs(query(collection(db, "memberships"), where("groupId", "==", selectedGroupId)));
          groupMemberships = snap.docs.map((d) => toMembership(d.data() as Record<string, unknown>));
        } catch {
          // Optional, as above.
        }
        const groupMembers = membersOf(groupData, groupMemberships);

        const userDocs = await Promise.all(groupMembers.map((m) => getDoc(doc(db, "user", m.uid))));
        const userMap = new Map<string, { name: string; email: string }>();
        for (const profileSnap of userDocs) {
          if (!profileSnap.exists()) continue;
          const data = profileSnap.data() as Record<string, unknown>;
          userMap.set(profileSnap.id, {
            name: toStringOrFallback(data.displayName, toStringOrFallback(data.name, "")),
            email: toStringOrFallback(data.email, ""),
          });
        }

        const rows: MemberRow[] = groupMembers.map((m) => {
          const profile = userMap.get(m.uid);
          return {
            memberId: m.uid,
            name: profile?.name || m.name || "Unknown user",
            email: profile?.email ?? "",
            role: m.role,
            status: "active",
            joinedAt: toDate(m.joinedAt),
            canManage: canChangeMember(picked.role, user.uid, m),
          };
        });

        // Pending invites: username invites (group_invites), the ones the app shows.
        let inviteRows: PendingInviteRow[] = [];
        try {
          const res = await fetch(`/api/groups/${selectedGroupId}`, {
            headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          });
          if (res.ok) {
            const body = (await res.json()) as { pendingInvites?: { id: string; inviteeName?: string; inviteeUsername?: string; createdAt?: string | null }[] };
            inviteRows = (body.pendingInvites ?? []).map((inv) => ({
              id: inv.id,
              label: inv.inviteeName || inv.inviteeUsername || "Someone",
              sentAt: inv.createdAt ? new Date(inv.createdAt) : null,
            }));
          }
        } catch {
          // The list is a convenience; inviting still works without it.
        }

        // The group's scheduled calls that started this month (server side:
        // see /api/groups/[id]/stats).
        let monthCalls: number | null = null;
        try {
          const res = await fetch(`/api/groups/${encodeURIComponent(selectedGroupId)}/stats`, {
            headers: { Authorization: `Bearer ${await user.getIdToken()}` },
          });
          if (res.ok) monthCalls = ((await res.json()) as { groupCallsThisMonth?: number }).groupCallsThisMonth ?? 0;
        } catch {
          // shown as a dash
        }

        if (cancelled) return;

        setGroupId(selectedGroupId);
        setNoGroup(false);
        const loaded: GroupSettings = {
          name: toStringOrFallback(groupData.name, "Your group"),
          description: toStringOrFallback(groupData.description, ""),
          isPrivate: Boolean(groupData.isPrivate),
          requiresApproval: groupData.requiresApproval === true,
          interests: normalizeInterests(groupData.interests),
        };
        // A quiet refresh leaves the form alone if someone has started editing it.
        const editing = shown && JSON.stringify(form.current) !== JSON.stringify(shown.settings);
        savedSettings.current = loaded;
        if (!editing || shown?.groupId !== selectedGroupId) {
          setGroupName(loaded.name);
          setGroupDescription(loaded.description);
          setGroupPrivate(loaded.isPrivate);
          setRequiresApproval(loaded.requiresApproval);
          setGroupInterests(loaded.interests);
        }

        setMembers(rows.sort((a, b) => a.name.localeCompare(b.name)));
        setPendingInvites(inviteRows);
        setCallsThisMonth(monthCalls);

        try {
          const reportsSnap = await getDocs(
            query(collection(db, "reports"), where("groupId", "==", selectedGroupId))
          );
          setOpenReports(
            reportsSnap.docs.filter((docSnap) => {
              const status = toStringOrFallback((docSnap.data() as Record<string, unknown>).status, "open");
              return status !== "resolved" && status !== "dismissed";
            }).length
          );
        } catch {
          blockedCollections.push("reports");
          setOpenReports(0);
        }

        setBannedMembers(rows.filter((member) => member.status === "banned").length);

        if (blockedCollections.length > 0 && !shown) {
          toast.warning(`Some admin sections are limited by Firestore rules: ${blockedCollections.join(", ")}`);
        }
      } catch (error) {
        toast.error(`Failed loading group admin data: ${error instanceof Error ? error.message : "Unknown error"}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadData();
    return () => { cancelled = true; };
  }, [user]);

  // ── Schedule data loaders ─────────────────────────────────────────────────

  const loadScheduledCalls = useCallback(async () => {
    setLoadingCalls(true);
    try {
      // Rules let platform admins read every scheduled call; anyone else only
      // calls they booked (or are in), so ask for exactly those.
      if (!user || adminLoading) return;
      const scheduled = where("status", "==", "scheduled");
      const snap = await getDocs(
        isAdmin
          ? query(collection(db, "scheduledGroupCalls"), scheduled)
          : query(collection(db, "scheduledGroupCalls"), scheduled, where("creatorId", "==", user.uid))
      );
      const calls: ScheduledCallRecord[] = snap.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: docSnap.id,
            creatorId: (d.creatorId as string) ?? "",
            creatorName: (d.creatorName as string) ?? "Unknown",
            participantIds: (d.participantIds as string[]) ?? [],
            scheduledAt: (d.scheduledAt as Timestamp).toDate(),
            callType: (d.callType as string) ?? "audio",
            status: (d.status as string) ?? "scheduled",
          };
        })
        .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
      setScheduledCalls(calls);
    } catch {
      toast.error("Failed to load scheduled calls");
    } finally {
      setLoadingCalls(false);
    }
  }, [user, isAdmin, adminLoading]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const snap = await getDocs(collection(db, "user"));
      const users: AppUser[] = [];
      for (const docSnap of snap.docs) {
        const d = docSnap.data();
        // Push tokens are private. The app registers a public yes/no hint
        // (`hasPushToken`); documents from before that hint fall back to the token.
        const reachable = (d.hasPushToken as boolean | undefined) ?? Boolean(d.fcmToken);
        if (!reachable) continue;
        users.push({
          uid: docSnap.id,
          name: ((d.name ?? d.username ?? d.displayName ?? d.email ?? "Unknown") as string),
        });
      }
      setAppUsers(users);
    } catch {
      toast.error("Failed to load users");
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  useEffect(() => {
    void loadScheduledCalls();
  }, [loadScheduledCalls]);

  useEffect(() => {
    if (showForm && appUsers.length === 0) {
      void loadUsers();
    }
  }, [showForm, appUsers.length, loadUsers]);

  // ── Handlers ─────────────────────────────────────────────────────────────

  // Invite by username: the invite appears in the person's app (group_invites).
  // There was an email box here that saved an invite nothing read and sent no email.
  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    const username = inviteUsername.trim().replace(/^@/, "").toLowerCase();
    if (!username || !user || !groupId) return;
    setInviting(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ username }),
      });
      const body = (await res.json().catch(() => ({}))) as { inviteeName?: string; error?: string };
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const name = body.inviteeName || username;
      setPendingInvites((prev) => [{ id: `${Date.now()}`, label: name, sentAt: new Date() }, ...prev]);
      toast.success(`Invite sent to ${name}. It shows in their Operator app.`);
      setInviteUsername("");
    } catch (error) {
      toast.error(`Couldn't invite: ${error instanceof Error ? error.message : "Unknown error"}`);
    } finally {
      setInviting(false);
    }
  }

  // Roles (the `roles` map) and removal (memberIds / members) live on the group document.
  async function updateMemberRole(memberId: string, role: string, name: string) {
    if (!groupId) return;
    try {
      // Only managers may write `roles` (rules); "member" is the absence of a role.
      await updateDoc(doc(db, "groups", groupId), {
        [`roles.${memberId}`]: role === "member" ? deleteField() : role,
      });
      setMembers((prev) => prev.map((m) => (m.memberId === memberId ? { ...m, role } : m)));
      toast.success(`Role updated for ${name}`);
    } catch (error) {
      toast.error(`Failed to update role: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  async function removeMember(memberId: string, name: string) {
    if (!groupId) return;
    try {
      await updateDoc(doc(db, "groups", groupId), {
        memberIds: arrayRemove(memberId),
        [`members.${memberId}`]: deleteField(),
        [`roles.${memberId}`]: deleteField(),
      });
      setMembers((prev) => prev.filter((member) => member.memberId !== memberId));
      toast.success(`${name} removed`);
    } catch (error) {
      toast.error(`Failed to remove member: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  async function saveGroupSettings() {
    if (!groupId) return;
    try {
      await updateDoc(doc(db, "groups", groupId), {
        name: groupName,
        description: groupDescription,
        isPrivate: groupPrivate,
        requiresApproval: !groupPrivate && requiresApproval,
        interests: normalizeInterests(groupInterests),
      });
      savedSettings.current = {
        name: groupName,
        description: groupDescription,
        isPrivate: groupPrivate,
        requiresApproval: !groupPrivate && requiresApproval,
        interests: normalizeInterests(groupInterests),
      };
      if (user) {
        remember<GroupAdminSnapshot>(user.uid, GROUP_ADMIN_KEY, {
          groupId, noGroup, settings: savedSettings.current, members, pendingInvites, callsThisMonth, openReports, bannedMembers,
        });
      }
      toast.success("Group settings saved");
    } catch (error) {
      toast.error(`Failed saving group settings: ${error instanceof Error ? error.message : "Unknown error"}`);
    }
  }

  function toggleParticipant(uid: string) {
    setSelectedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }

  async function handleScheduleCall(e: React.FormEvent) {
    e.preventDefault();
    if (!user) { toast.error("Not signed in"); return; }
    if (!scheduledAt) { toast.error("Pick a date and time"); return; }
    if (selectedUids.size === 0) { toast.error("Select at least one participant"); return; }

    const scheduledDate = new Date(scheduledAt);
    if (scheduledDate <= new Date()) {
      toast.error("Scheduled time must be in the future");
      return;
    }

    setSubmitting(true);
    try {
      const callId = crypto.randomUUID();
      const participantIds = [
        user.uid,
        ...Array.from(selectedUids).filter((uid) => uid !== user.uid),
      ];

      const participantNames: Record<string, string> = {};

      for (const uid of participantIds) {
        const appUser = appUsers.find((u) => u.uid === uid);
        if (appUser) participantNames[uid] = appUser.name;
      }

      await setDoc(doc(db, "scheduledGroupCalls", callId), {
        callId,
        creatorId: user.uid,
        creatorName: user.displayName ?? user.email ?? "Operator",
        participantIds,
        participantNames,
        // No push tokens here: they are private, the server finds them by user id.
        scheduledAt: Timestamp.fromDate(scheduledDate),
        callType,
        showUser,
        ...(durationMinutes ? { durationMinutes: Number(durationMinutes) } : {}),
        status: "scheduled",
        createdAt: Timestamp.now(),
      });

      toast.success("Call scheduled - it will fire automatically at the chosen time");
      setShowForm(false);
      setScheduledAt("");
      setSelectedUids(new Set());
      setCallType("audio");
      setDurationMinutes("");
      setShowUser(false);
      await loadScheduledCalls();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to schedule call");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelCall(callId: string) {
    setCancelling(callId);
    try {
      await updateDoc(doc(db, "scheduledGroupCalls", callId), { status: "cancelled" });
      toast.success("Scheduled call cancelled");
      setScheduledCalls((prev) => prev.filter((c) => c.id !== callId));
    } catch {
      toast.error("Failed to cancel call");
    } finally {
      setCancelling(null);
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (noGroup) {
    // Non-admins are being sent to /dashboard (effect above); admins see why it is empty.
    return (
      <div className="max-w-5xl mx-auto">
        <h1 className="font-heading font-bold text-3xl text-foreground mb-1">Group Admin</h1>
        <p className="text-muted-foreground">
          {adminLoading || !isAdmin
            ? "Taking you to your dashboard..."
            : "You don't manage any groups. Group Admin shows a group you created, or one where you are an admin or moderator."}
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-8">
        <h1 className="font-heading font-bold text-3xl text-foreground mb-1">Group Admin</h1>
        <p className="text-muted-foreground">{groupName} - manage your group, members, and calls.</p>
      </div>

      {/* Whether this group is calling at all - above the stats, because a
          group created from waitlist demand arrives with calls off and nothing
          else on this page explains why nobody is being called. */}
      <GroupCallsToggle groupId={groupId} />

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4 mb-8">
        {stats.map((stat) => (
          <div key={stat.label} className="bg-card rounded-2xl p-4 border border-border/60">
            <div className="flex items-center gap-2 mb-2">
              <stat.icon className="w-4 h-4 text-primary" />
              <span className="text-xs text-muted-foreground">{stat.label}</span>
            </div>
            <div className="font-heading font-bold text-2xl text-foreground">{stat.value}</div>
          </div>
        ))}
      </div>

      {loading && (
        <div className="mb-6 rounded-xl border border-border/60 bg-card p-4 text-sm text-muted-foreground">
          Loading group admin data from Firestore...
        </div>
      )}

      <Tabs defaultValue={defaultTab}>
        <TabsList className="grid grid-cols-4 w-full mb-6">
          <TabsTrigger value="members" className="gap-1.5 text-xs"><Users className="w-3.5 h-3.5" />Members</TabsTrigger>
          <TabsTrigger value="schedule" className="gap-1.5 text-xs"><Calendar className="w-3.5 h-3.5" />Schedule</TabsTrigger>
          <TabsTrigger value="moderation" className="gap-1.5 text-xs"><Shield className="w-3.5 h-3.5" />Moderation</TabsTrigger>
          <TabsTrigger value="settings" className="gap-1.5 text-xs"><Settings className="w-3.5 h-3.5" />Settings</TabsTrigger>
        </TabsList>

        {/* ── Members ── */}
        <TabsContent value="members" className="space-y-5">
          <div className="bg-card rounded-2xl p-5 border border-border/60">
            <div className="flex items-center gap-2 mb-4">
              <UserPlus className="w-4 h-4 text-primary" />
              <h2 className="font-semibold text-sm text-foreground">Invite a member</h2>
            </div>
            <form onSubmit={handleInvite} className="flex gap-2">
              <Input
                placeholder="Their Operator username"
                aria-label="Username"
                value={inviteUsername}
                onChange={(e) => setInviteUsername(e.target.value)}
                autoCapitalize="none"
                className="flex-1"
              />
              <Button type="submit" disabled={inviting || !inviteUsername.trim()} className="gradient-gold border-0 text-primary-foreground font-semibold">
                {inviting ? "Sending..." : "Send invite"}
              </Button>
            </form>
            {pendingInvites.length > 0 && (
              <div className="mt-4 space-y-2">
                <p className="text-xs text-muted-foreground font-medium">Pending invites</p>
                {pendingInvites.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between text-xs">
                    <span className="text-foreground">{inv.label}</span>
                    <span className="text-muted-foreground">Sent {formatRelativeDate(inv.sentAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-card rounded-2xl border border-border/60 overflow-hidden">
            <div className="p-4 border-b border-border/60 flex items-center justify-between">
              <h2 className="font-semibold text-sm text-foreground">Members ({members.length})</h2>
            </div>
            <div className="divide-y divide-border/60">
              {members.map((m) => (
                <div key={m.memberId} className="p-4 flex items-center gap-4">
                  <div className="w-9 h-9 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-xs shrink-0">
                    {m.name[0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground">{m.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {[m.email, `Joined ${formatDate(m.joinedAt)}`].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className={`text-xs capitalize ${m.status === "pending" ? "border-amber-300 text-amber-700 bg-amber-50" : ""}`}
                    >
                      {m.status}
                    </Badge>
                    <select
                      value={m.role}
                      className="text-xs border border-border rounded-lg px-2 py-1 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                      disabled={!m.canManage}
                      onChange={(event) => { void updateMemberRole(m.memberId, event.target.value, m.name); }}
                    >
                      <option value="member">Member</option>
                      <option value="moderator">Moderator</option>
                      <option value="admin">Admin</option>
                    </select>
                    <button
                      className="text-xs text-destructive hover:underline disabled:opacity-40 disabled:cursor-not-allowed"
                      disabled={!m.canManage}
                      onClick={() => { void removeMember(m.memberId, m.name); }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* ── Schedule ── */}
        <TabsContent value="schedule" className="space-y-4">

          {/* Scheduled calls list + create form */}
          <div className="bg-card rounded-2xl border border-border/60 overflow-hidden">
            <div className="p-4 border-b border-border/60 flex items-center justify-between">
              <h2 className="font-semibold text-sm text-foreground">Scheduled calls</h2>
              <Button
                size="sm"
                className="gradient-gold border-0 text-primary-foreground font-semibold gap-1.5"
                onClick={() => setShowForm((v) => !v)}
              >
                <Plus className="w-3.5 h-3.5" />
                {showForm ? "Cancel" : "Schedule call"}
              </Button>
            </div>

            {showForm && (
              <form onSubmit={handleScheduleCall} className="p-5 border-b border-border/60 space-y-4 bg-muted/30">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className="text-xs text-muted-foreground mb-1 block">Date &amp; time</Label>
                    <Input
                      type="datetime-local"
                      min={toLocalDatetimeMin()}
                      value={scheduledAt}
                      onChange={(e) => setScheduledAt(e.target.value)}
                      required
                      className="text-sm"
                    />
                  </div>
                  <div>
                    <Label className="text-xs text-muted-foreground mb-1 block">Call type</Label>
                    <select
                      value={callType}
                      onChange={(e) => setCallType(e.target.value as "audio" | "video")}
                      className="w-full h-9 border border-input rounded-lg px-3 text-sm bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="audio">Audio</option>
                      <option value="video">Video</option>
                    </select>
                  </div>
                </div>

                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">Max duration (minutes) - optional</Label>
                  <Input
                    type="number"
                    min={1}
                    max={180}
                    placeholder="No limit"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value === "" ? "" : Number(e.target.value))}
                    className="text-sm w-40"
                  />
                </div>

                <div>
                  <Label className="text-xs text-muted-foreground mb-2 block">
                    Participants{appUsers.length > 0 && (
                      <span className="text-foreground font-medium"> ({selectedUids.size} selected)</span>
                    )}
                  </Label>

                  {loadingUsers ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Loading users…
                    </div>
                  ) : appUsers.length === 0 ? (
                    <p className="text-xs text-muted-foreground py-2">
                      No users with FCM tokens found. Users must have the mobile app installed and notifications enabled to receive calls.
                    </p>
                  ) : (
                    <div className="max-h-48 overflow-y-auto rounded-xl border border-border divide-y divide-border/60">
                      {appUsers.map((u) => (
                        <label
                          key={u.uid}
                          className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-accent/40 transition-colors"
                        >
                          <input
                            type="checkbox"
                            checked={selectedUids.has(u.uid)}
                            onChange={() => toggleParticipant(u.uid)}
                            className="rounded border-border accent-primary"
                          />
                          <div className="w-7 h-7 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-bold text-xs shrink-0">
                            {u.name[0]?.toUpperCase() ?? "?"}
                          </div>
                          <span className="text-sm text-foreground truncate">{u.name}</span>
                          {u.uid === user?.uid && (
                            <span className="text-xs text-muted-foreground ml-auto shrink-0">you</span>
                          )}
                        </label>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between py-1">
                  <div>
                    <p className="text-sm font-medium text-foreground">Show partner identity</p>
                    <p className="text-xs text-muted-foreground">When off, participants see a generic label instead of each other&apos;s names</p>
                  </div>
                  <Switch checked={showUser} onCheckedChange={setShowUser} />
                </div>

                <div className="flex gap-2 justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => { setShowForm(false); setSelectedUids(new Set()); setScheduledAt(""); setShowUser(false); }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    className="gradient-gold border-0 text-primary-foreground font-semibold"
                    disabled={submitting || selectedUids.size === 0 || !scheduledAt}
                  >
                    {submitting ? (
                      <><Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />Scheduling…</>
                    ) : (
                      "Confirm schedule"
                    )}
                  </Button>
                </div>
              </form>
            )}

            {loadingCalls ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground p-5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Loading…
              </div>
            ) : scheduledCalls.length === 0 ? (
              <div className="p-5 text-center text-sm text-muted-foreground">
                No upcoming scheduled calls.
              </div>
            ) : (
              <div className="divide-y divide-border/60">
                {scheduledCalls.map((call) => {
                  const isPast = call.scheduledAt <= new Date();
                  return (
                    <div key={call.id} className="p-4 flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                        {call.callType === "video" ? (
                          <Video className="w-4 h-4 text-primary" />
                        ) : (
                          <Phone className="w-4 h-4 text-primary" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-foreground">
                          {call.callType === "video" ? "Video" : "Audio"} call - {call.participantIds.length} participant{call.participantIds.length !== 1 ? "s" : ""}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {formatScheduledAt(call.scheduledAt)} · {call.creatorName}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className={`text-xs shrink-0 ${isPast ? "border-amber-300 text-amber-700 bg-amber-50" : "border-green-300 text-green-700 bg-green-50"}`}
                      >
                        {isPast ? "firing soon" : "scheduled"}
                      </Badge>
                      <button
                        onClick={() => { void handleCancelCall(call.id); }}
                        disabled={cancelling === call.id}
                        className="text-muted-foreground hover:text-destructive transition-colors disabled:opacity-50 ml-1"
                        aria-label="Cancel"
                      >
                        {cancelling === call.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <X className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* "Default call window" (scheduleSettings: hours, max calls a day, weekends)
              was here: nothing in the app or its pairing reads it. The stored value stays. */}
        </TabsContent>

        {/* ── Moderation ── */}
        <TabsContent value="moderation" className="space-y-4">
          <div className="bg-card rounded-2xl p-6 border border-border/60">
            <h2 className="font-semibold text-foreground mb-4">Moderation</h2>
            {/* The "Open" buttons (reported calls, banned members, admin notice) did
                nothing; the counts stay. Reports are handled by the Operator team. */}
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: "Open reports", value: openReports },
                { label: "Banned members", value: bannedMembers },
              ].map((item) => (
                <div key={item.label} className="p-4 rounded-xl border border-border/60">
                  <p className="text-xs text-muted-foreground">{item.label}</p>
                  <p className="font-heading font-bold text-xl text-foreground">{item.value}</p>
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground mt-3">
              Reports from this group go to the Operator team, who review them.
            </p>
          </div>
        </TabsContent>

        {/* ── Settings ── */}
        <TabsContent value="settings" className="space-y-4">
          <div className="bg-card rounded-2xl p-6 border border-border/60 space-y-5">
            <h2 className="font-semibold text-foreground">Group settings</h2>
            <div>
              <Label className="text-sm font-medium mb-1.5 block">Group name</Label>
              <Input value={groupName} onChange={(event) => setGroupName(event.target.value)} />
            </div>
            <div>
              <Label className="text-sm font-medium mb-1.5 block">Description</Label>
              <textarea
                value={groupDescription}
                onChange={(event) => setGroupDescription(event.target.value)}
                className="w-full min-h-[80px] resize-none rounded-xl border border-input bg-background px-3 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <div className="flex items-start justify-between gap-4 pt-2 border-t border-border">
              <div>
                <p className="text-sm font-medium text-foreground">Private group</p>
                <p className="text-xs text-muted-foreground mt-0.5">Hidden from Browse groups; people join by invite or QR.</p>
              </div>
              <Switch checked={groupPrivate} onCheckedChange={setGroupPrivate} aria-label="Private group" />
            </div>
            {!groupPrivate && (
              <div className="flex items-start justify-between gap-4 pt-2 border-t border-border">
                <div>
                  <p className="text-sm font-medium text-foreground">Members need approval</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Joining from Browse groups sends a request you approve.</p>
                </div>
                <Switch checked={requiresApproval} onCheckedChange={setRequiresApproval} aria-label="Members need approval" />
              </div>
            )}
            <div className="pt-2 border-t border-border">
              <Label className="text-sm font-medium mb-1.5 block">Interests</Label>
              <InterestsPicker value={groupInterests} onChange={setGroupInterests} />
            </div>
            {/* "Allow member-to-member calls" (allowMemberCalls) was here: nothing reads it. */}
            <Button
              className="gradient-gold border-0 text-primary-foreground font-semibold"
              onClick={() => { void saveGroupSettings(); }}
            >
              Save settings
            </Button>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
