"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { auth } from "@/lib/firebase";
import { recall, remember } from "@/lib/page-cache";
import { Users, BarChart3, Shield, Settings, Search, AlertTriangle, CheckCircle2, Phone, Globe, Archive, Trash2,
  UsersRound, Megaphone } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { useAdminRole } from "@/hooks/useAdminRole";
import { OutreachSourcesPanel } from "@/components/admin/OutreachSourcesPanel";
import { ReportsQueue } from "@/components/admin/ReportsQueue";
import { GroupRequestsPanel } from "@/components/admin/GroupRequestsPanel";
import { DeletionRequestsPanel } from "@/components/admin/DeletionRequestsPanel";
import { ACCOUNT_LABEL, ACCOUNT_TONE } from "@/components/admin/moderationFormat";
import type { AccountStatus, QueueCounts } from "@/lib/moderation-model";
import { firebaseProjectId } from "@/lib/firebase-env";

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  status: AccountStatus;
  warnings: number;
  reportsReceived: number;
  reportsMade: number;
  joinedAt: Date | null;
}

interface ArchiveRow {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  status: string;
  matchedDocumentCount: number;
  archivedAt: string | null;
  deletedAt: string | null;
  completedAt: string | null;
  archivedBy: string | null;
  deletedBy: string | null;
  deletionReason: string;
  deletionType: string;
}

// The app's user-management Cloud Function, in the project the site uses. This
// URL was once hardcoded to a different project, which rejected the site's ID
// tokens outright - the function verifies the token with its own project's
// Admin SDK, and a token is only valid for its issuer.
//
// Derived rather than hardcoded so it can never again name a project the rest
// of the site has left. It does require the function to be deployed in
// `operator-calling`; that lives in the app repo, not this one.
const USER_MANAGEMENT_FUNCTION_URL = `https://us-central1-${firebaseProjectId()}.cloudfunctions.net/sendFcmMessage`;

/** What the overview last showed, kept for the tab (lib/page-cache.ts). */
interface OverviewSnapshot {
  users: UserRow[];
  unresolvedReports: number;
  groupsCount: number;
  callsToday: number;
  completedCalls30d: number;
  failedCalls30d: number;
}
const OVERVIEW_KEY = "super-admin-overview";

export function SuperAdminDashboard() {
  const { user, loading: authLoading } = useAuth();
  const [userSearch, setUserSearch] = useState("");

  // Back on Super Admin: start from what it last showed and refresh quietly.
  const [start] = useState(() =>
    recall<OverviewSnapshot>(typeof window !== "undefined" ? auth.currentUser?.uid : null, OVERVIEW_KEY)
  );
  const [loading, setLoading] = useState(!start);
  const [users, setUsers] = useState<UserRow[]>(start?.users ?? []);
  const [unresolvedReports, setUnresolvedReports] = useState(start?.unresolvedReports ?? 0);
  const [archives, setArchives] = useState<ArchiveRow[]>([]);
  const [deletingUserId, setDeletingUserId] = useState<string | null>(null);
  const [purgingArchiveId, setPurgingArchiveId] = useState<string | null>(null);
  const [restoringArchiveId, setRestoringArchiveId] = useState<string | null>(null);
  const [loadingArchives, setLoadingArchives] = useState(false);
  const [groupsCount, setGroupsCount] = useState(start?.groupsCount ?? 0);
  const [callsToday, setCallsToday] = useState(start?.callsToday ?? 0);
  const [completedCalls30d, setCompletedCalls30d] = useState(start?.completedCalls30d ?? 0);
  const [failedCalls30d, setFailedCalls30d] = useState(start?.failedCalls30d ?? 0);

  // Keep the remembered copy in step with the page (deletions included).
  useEffect(() => {
    if (!user || loading) return;
    remember<OverviewSnapshot>(user.uid, OVERVIEW_KEY, {
      users, unresolvedReports, groupsCount, callsToday, completedCalls30d, failedCalls30d,
    });
  }, [user, loading, users, unresolvedReports, groupsCount, callsToday, completedCalls30d, failedCalls30d]);

  // Authority comes from the `admins` collection, not from the `user` document
  // - see hooks/useAdminRole.ts. Server routes re-check regardless.
  const { isSuperAdmin } = useAdminRole();
  const canPermanentlyDeleteArchives = isSuperAdmin;

  const filteredUsers = users.filter(
    (u) =>
      !userSearch ||
      u.name.toLowerCase().includes(userSearch.toLowerCase()) ||
      u.email.toLowerCase().includes(userSearch.toLowerCase())
  );

  const openReportsCount = unresolvedReports;

  const platformStats = useMemo(
    () => [
      { icon: Users, label: "Total users", value: users.length.toLocaleString() },
      { icon: Globe, label: "Active groups", value: groupsCount.toLocaleString() },
      { icon: Phone, label: "Calls today", value: callsToday.toLocaleString() },
      {
        icon: CheckCircle2,
        label: "Connection rate (30d)",
        value: percentage(completedCalls30d, completedCalls30d + failedCalls30d),
      },
    ],
    [callsToday, completedCalls30d, failedCalls30d, groupsCount, users.length]
  );

  const systemHealth = useMemo(
    () => [
      { label: "Open reports", value: openReportsCount.toString(), ok: openReportsCount < 10 },
      { label: "Banned users", value: users.filter((u) => u.status === "banned").length.toString(), ok: true },
      { label: "Suspended users", value: users.filter((u) => u.status === "suspended").length.toString(), ok: true },
      { label: "Completed calls (30d)", value: completedCalls30d.toString(), ok: true },
      { label: "Failed calls (30d)", value: failedCalls30d.toString(), ok: failedCalls30d < completedCalls30d + 5 },
    ],
    [completedCalls30d, failedCalls30d, openReportsCount, users]
  );

  // Loaded through /api/admin/overview rather than the client SDK. Three of
  // these five reads are denied by the shared Firestore ruleset, and one denial
  // failed the whole batch - see the route for which and why.
  useEffect(() => {
    let cancelled = false;

    async function loadData() {
      if (authLoading) return;
      if (!user) {
        setLoading(false);
        return;
      }

      const shown = recall<OverviewSnapshot>(user.uid, OVERVIEW_KEY);
      if (!shown) setLoading(true);
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/admin/overview", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Failed to load admin data");
        if (cancelled) return;

        setUsers(
          (data.users ?? []).map((row: Record<string, unknown>) => ({
            ...row,
            joinedAt: row.joinedAt ? new Date(row.joinedAt as string) : null,
          })) as UserRow[]
        );
        setUnresolvedReports(typeof data.unresolvedReports === "number" ? data.unresolvedReports : 0);
        setGroupsCount(data.groupsCount ?? 0);
        setCallsToday(data.callsToday ?? 0);
        setCompletedCalls30d(data.completedCalls30d ?? 0);
        setFailedCalls30d(data.failedCalls30d ?? 0);
      } catch (error) {
        if (!cancelled) {
          toast.error(
            `Failed loading admin data: ${
              error instanceof Error ? error.message : "Unknown error"
            }`
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadData();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  async function loadArchives() {
    if (!user) return;
    try {
      setLoadingArchives(true);
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/archive", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to load archive");
      setArchives(data.archives ?? []);
    } catch (error) {
      toast.error(
        `Failed loading archive: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    } finally {
      setLoadingArchives(false);
    }
  }

  async function archiveAndDeleteUser(userRow: UserRow) {
    if (!user) {
      toast.error("Please sign in first.");
      return;
    }
    if (user.uid === userRow.id) {
      toast.error("You cannot archive/delete your own admin account.");
      return;
    }
    const confirmed = window.confirm(
      `Archive and delete ${userRow.name}? This will archive database references, remove active contact/group references, and delete their Auth account.`
    );
    if (!confirmed) return;
    const reason = window.prompt(
      "Reason for archive/delete (stored in the Archive record):",
      "Admin deleted user account from dashboard"
    );
    if (reason === null) return;

    try {
      setDeletingUserId(userRow.id);
      const token = await user.getIdToken();
      const res = await fetch(USER_MANAGEMENT_FUNCTION_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "deleteUser",
          userId: userRow.id,
          reason: reason.trim() || "Admin deleted user account from dashboard",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Archive/delete failed");

      setUsers((prev) => prev.filter((row) => row.id !== userRow.id));
      toast.success(
        `Archived and deleted ${userRow.name}. ${data.matchedDocumentCount ?? 0} matching documents archived.`
      );
      await loadArchives();
    } catch (error) {
      toast.error(
        `Failed to archive/delete user: ${
          error instanceof Error ? error.message : "Unknown error"
        }`
      );
    } finally {
      setDeletingUserId(null);
    }
  }

  async function restoreArchive(archive: ArchiveRow) {
    if (!user || !isSuperAdmin) return;
    if (!window.confirm(`Restore ${archive.displayName}'s account? Their profile, contacts and groups come back; they sign in again with the same phone number.`)) return;
    try {
      setRestoringArchiveId(archive.id);
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/archive", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ archiveId: archive.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Failed to restore");
      toast.success(`${archive.displayName}'s account restored.`);
      await loadArchives();
    } catch (error) {
      toast.error(`Failed to restore: ${error instanceof Error ? error.message : "Unknown error"}`);
    } finally {
      setRestoringArchiveId(null);
    }
  }

  async function permanentlyDeleteArchive(archive: ArchiveRow) {
    if (!user) return;
    if (!canPermanentlyDeleteArchives) {
      toast.error("Only super admins can remove Archive records.");
      return;
    }

    const reference = window.prompt(
      "Enter the written user request reference before permanently deleting this archive:"
    );
    if (!reference?.trim()) return;
    const confirmed = window.confirm(
      `Permanently remove archive ${archive.id}? This cannot be undone.`
    );
    if (!confirmed) return;

    try {
      setPurgingArchiveId(archive.id);
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/archive", {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          archiveId: archive.id,
          writtenRequestReference: reference.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete archive");
      setArchives((prev) => prev.filter((row) => row.id !== archive.id));
      toast.success("Archive permanently removed.");
    } catch (error) {
      toast.error(
        `Failed to remove archive: ${
          error instanceof Error ? error.message : "Unknown error"
        }`
      );
    } finally {
      setPurgingArchiveId(null);
    }
  }

  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-8 flex items-start justify-between">
        <div>
          <h1 className="font-heading font-bold text-3xl text-foreground mb-1">Super Admin</h1>
          <p className="text-muted-foreground">Platform-wide management and oversight.</p>
        </div>
        <Link
          href="/admin/super/reports"
          className={cn(buttonVariants({ variant: "outline" }), "gap-1.5 border-amber-400 text-amber-700 bg-amber-50 hover:bg-amber-100")}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          Reports ({openReportsCount} open)
        </Link>
      </div>

      {/* Platform stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {platformStats.map((stat) => (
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
          Loading admin data from Firestore...
        </div>
      )}

      <Tabs defaultValue="users" onValueChange={(value) => {
        if (value === "archive") void loadArchives();
      }}>
        <TabsList className="grid grid-cols-3 sm:grid-cols-7 w-full mb-6">
          <TabsTrigger value="users" className="gap-1.5 text-xs"><Users className="w-3.5 h-3.5" />Users</TabsTrigger>
          <TabsTrigger value="moderation" className="gap-1.5 text-xs"><Shield className="w-3.5 h-3.5" />Reports ({openReportsCount})</TabsTrigger>
          <TabsTrigger value="analytics" className="gap-1.5 text-xs"><BarChart3 className="w-3.5 h-3.5" />Analytics</TabsTrigger>
          <TabsTrigger value="outreach" className="gap-1.5 text-xs"><Megaphone className="w-3.5 h-3.5" />Outreach</TabsTrigger>
          <TabsTrigger value="archive" className="gap-1.5 text-xs"><Archive className="w-3.5 h-3.5" />Archive</TabsTrigger>
          <TabsTrigger value="group-requests" className="gap-1.5 text-xs"><UsersRound className="w-3.5 h-3.5" />Group requests</TabsTrigger>
          <TabsTrigger value="deletions" className="gap-1.5 text-xs"><Trash2 className="w-3.5 h-3.5" />Deletions</TabsTrigger>
          <TabsTrigger value="system" className="gap-1.5 text-xs"><Settings className="w-3.5 h-3.5" />System</TabsTrigger>
        </TabsList>

        {/* Users */}
        <TabsContent value="users" className="space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Search users by name or email..."
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
            />
          </div>

          <div className="bg-card rounded-2xl border border-border/60 overflow-hidden">
            <div className="divide-y divide-border/60">
              {filteredUsers.map((u) => (
                <div key={u.id} className="p-4 flex items-center gap-4">
                  <div className="w-9 h-9 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-xs shrink-0">
                    {u.name[0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-foreground">{u.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {u.email} · Joined {formatDate(u.joinedAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge variant="outline" className={`text-xs ${ACCOUNT_TONE[u.status]}`}>
                      {ACCOUNT_LABEL[u.status]}
                    </Badge>
                    {/* Role is read-only here. It used to be a dropdown writing the
                        legacy `role` field on the user document straight from the
                        browser, which the app's rules no longer allow (and which
                        was the weakness the `admins` collection replaced). */}
                    <span className="text-xs text-muted-foreground capitalize">{u.role.replace("_", " ")}</span>
                    <Link
                      href={`/admin/super/users/${u.id}`}
                      className="text-xs text-primary hover:underline whitespace-nowrap"
                    >
                      Moderation
                      {u.reportsReceived + u.reportsMade + u.warnings > 0 && (
                        <span className="ml-1 text-muted-foreground">
                          ({u.reportsReceived} received · {u.reportsMade} made · {u.warnings} warned)
                        </span>
                      )}
                    </Link>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={deletingUserId === u.id}
                      className="h-7 gap-1.5 border-destructive/30 text-destructive hover:bg-destructive/5"
                      onClick={() => {
                        void archiveAndDeleteUser(u);
                      }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {deletingUserId === u.id ? "Archiving..." : "Archive/Delete"}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* Reports: the moderation queue. Opening a report does not change it. */}
        <TabsContent value="moderation" className="space-y-4">
          <ReportsQueue onCounts={(c: QueueCounts) => setUnresolvedReports(c.unresolved)} />
        </TabsContent>

        {/* Analytics */}
        <TabsContent value="analytics" className="space-y-4">
          <div className="bg-card rounded-2xl p-6 border border-border/60">
            <h2 className="font-semibold text-foreground mb-6">Platform overview (last 30 days)</h2>
            <div className="grid grid-cols-2 gap-y-6 gap-x-8">
              {[
                { label: "New users", value: users.filter((u) => isWithinDays(u.joinedAt, 30)).length.toString(), change: "live" },
                { label: "Active groups", value: groupsCount.toString(), change: "live" },
                { label: "Total calls completed", value: completedCalls30d.toString(), change: "30d" },
                {
                  label: "Avg calls per user",
                  value: users.length > 0 ? (completedCalls30d / users.length).toFixed(1) : "0.0",
                  change: "30d",
                },
                { label: "Open reports", value: openReportsCount.toString(), change: "live" },
                { label: "Calls today", value: callsToday.toString(), change: "today" },
              ].map((item) => (
                <div key={item.label}>
                  <p className="text-xs text-muted-foreground mb-1">{item.label}</p>
                  <div className="flex items-baseline gap-2">
                    <span className="font-heading font-bold text-xl text-foreground">{item.value}</span>
                    <span className="text-xs font-medium text-muted-foreground">
                      {item.change}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* Outreach - demand sources and tracked waitlist links */}
        <TabsContent value="outreach" className="space-y-4">
          <OutreachSourcesPanel />
        </TabsContent>

        {/* Archive */}
        <TabsContent value="archive" className="space-y-4">
          <div className="bg-card rounded-2xl border border-border/60 overflow-hidden">
            <div className="p-4 border-b border-border/60 flex items-center justify-between gap-4">
              <div>
                <h2 className="font-semibold text-sm text-foreground">Archived users</h2>
                <p className="text-xs text-muted-foreground">
                  Completed user archive/delete actions and their captured database references.
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={() => void loadArchives()} disabled={loadingArchives}>
                {loadingArchives ? "Loading..." : "Refresh"}
              </Button>
            </div>
            <div className="divide-y divide-border/60">
              {archives.length === 0 && (
                <div className="p-5 text-sm text-muted-foreground">
                  {loadingArchives ? "Loading archived users..." : "No archived users yet."}
                </div>
              )}
              {archives.map((archive) => (
                <div key={archive.id} className="p-5 flex items-start justify-between gap-4">
                  <div>
                    <p className="text-sm font-semibold text-foreground">{archive.displayName}</p>
                    <p className="text-xs text-muted-foreground">
                      {archive.email || archive.userId} · Deleted {formatDate(archive.deletedAt ? new Date(archive.deletedAt) : null)}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Type: {archive.deletionType.replace("_", " ")} · By: {archive.deletedBy ?? archive.archivedBy ?? "unknown"}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Reason: {archive.deletionReason}
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Archive ID: {archive.id}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <Badge variant="outline" className="capitalize mb-2">
                      {archive.status}
                    </Badge>
                    <p className="text-xs text-muted-foreground">
                      {archive.matchedDocumentCount} docs captured
                    </p>
                    {isSuperAdmin && archive.status === "completed" && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={restoringArchiveId === archive.id}
                        className="mt-3 mr-2 h-7"
                        onClick={() => {
                          void restoreArchive(archive);
                        }}
                      >
                        {restoringArchiveId === archive.id ? "Restoring..." : "Restore account"}
                      </Button>
                    )}
                    {canPermanentlyDeleteArchives && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={purgingArchiveId === archive.id}
                        className="mt-3 h-7 border-destructive/30 text-destructive hover:bg-destructive/5"
                        onClick={() => {
                          void permanentlyDeleteArchive(archive);
                        }}
                      >
                        {purgingArchiveId === archive.id ? "Deleting..." : "Delete archive"}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* Deletion requests - filed in the app or on the website; an admin reviews them here */}
        <TabsContent value="group-requests" className="space-y-4">
          <GroupRequestsPanel />
        </TabsContent>

        <TabsContent value="deletions" className="space-y-4">
          <DeletionRequestsPanel />
        </TabsContent>

        {/* System */}
        <TabsContent value="system" className="space-y-4">
          {/* Health */}
          <div className="bg-card rounded-2xl p-6 border border-border/60">
            <h2 className="font-semibold text-foreground mb-4">System health</h2>
            <div className="space-y-3">
              {systemHealth.map((item) => (
                <div key={item.label} className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">{item.label}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">{item.value}</span>
                    <CheckCircle2 className={`w-3.5 h-3.5 ${item.ok ? "text-green-500" : "text-amber-500"}`} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Platform controls (new signups, stranger calls, maintenance mode) were here:
              nothing in the app, functions or website obeyed them. */}

          {/* "Seed dashboard starter data" was here: it wrote sample groups, reports and
              notifications into the real database. */}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function percentage(numerator: number, denominator: number): string {
  if (denominator <= 0) return "0%";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

function formatRelative(date: Date | null): string {
  if (!date) return "unknown time";
  const diffMs = Date.now() - date.getTime();
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  if (diffHours < 1) return "just now";
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

function isWithinDays(date: Date | null, days: number): boolean {
  if (!date) return false;
  const threshold = Date.now() - days * 24 * 60 * 60 * 1000;
  return date.getTime() >= threshold;
}

function formatDate(date: Date | null): string {
  if (!date) return "unknown";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
