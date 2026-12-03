"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAdminFetch } from "@/hooks/useAdminFetch";
import type { GroupRequestView } from "@/lib/group-requests";

// "Start a group" requests (/groups/start). Approve makes the group (public) with
// the requester as its creator, so they run it from /admin; Deny closes it.

const TONE: Record<GroupRequestView["status"], string> = {
  pending: "border-amber-400 text-amber-700 bg-amber-50",
  approved: "border-emerald-400 text-emerald-700 bg-emerald-50",
  denied: "border-border text-muted-foreground bg-muted/50",
};
const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "-");

export function GroupRequestsPanel() {
  const adminFetch = useAdminFetch();
  const [rows, setRows] = useState<GroupRequestView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await adminFetch<{ requests: GroupRequestView[] }>("/api/admin/group-requests");
      setRows(data.requests);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't load group requests");
      setRows([]);
    }
  }, [adminFetch]);
  useEffect(() => { void load(); }, [load]);

  async function review(r: GroupRequestView, action: "approve" | "deny") {
    setBusy(r.id);
    try {
      await adminFetch(`/api/admin/group-requests/${r.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast.success(action === "approve" ? `"${r.groupName}" created; ${r.requesterName || r.requesterEmail} runs it.` : "Request denied.");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That didn't work");
    } finally {
      setBusy(null);
    }
  }

  const pending = rows?.filter((r) => r.status === "pending").length ?? 0;
  return (
    <div className="bg-card rounded-2xl p-6 border border-border/60 space-y-4">
      <div>
        <h2 className="font-semibold text-foreground">Group requests {rows ? `(${pending} pending)` : ""}</h2>
        <p className="text-xs text-muted-foreground mt-0.5">From &quot;Start a group&quot;. Approving creates the group, public, with the requester as its admin.</p>
      </div>
      {rows === null ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No requests yet.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="rounded-xl border border-border/60 p-4" aria-label={`Group request ${r.groupName}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{r.groupName}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {r.requesterName || "-"} · {r.requesterEmail}{r.requesterUid ? " · signed in" : ""} · {r.location === "global" ? "Global" : r.location} · {when(r.createdAt)}
                  </p>
                  {r.description && <p className="text-sm text-foreground/80 mt-2 whitespace-pre-line">{r.description}</p>}
                  {r.memberEmails.length > 0 && (
                    <p className="text-xs text-muted-foreground mt-1">Wants to invite: {r.memberEmails.join(", ")}</p>
                  )}
                </div>
                <Badge variant="outline" className={TONE[r.status]}>{r.status[0].toUpperCase() + r.status.slice(1)}</Badge>
              </div>
              {r.status === "pending" ? (
                <div className="flex gap-2 mt-3">
                  <Button size="sm" disabled={busy === r.id} onClick={() => { void review(r, "approve"); }}>Approve</Button>
                  <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => { void review(r, "deny"); }}>Deny</Button>
                </div>
              ) : r.groupId ? (
                <p className="text-xs text-muted-foreground mt-2">
                  Approved {when(r.resolvedAt)} · <Link className="underline" href={`/dashboard/groups/${r.groupId}`}>the group</Link>
                </p>
              ) : (
                <p className="text-xs text-muted-foreground mt-2">Reviewed {when(r.resolvedAt)}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
