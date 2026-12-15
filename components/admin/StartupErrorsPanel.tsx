"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import {
  groupIncidents,
  type IncidentRow,
  type MessageOverride,
} from "@/lib/startup-errors";

// Errors the Operator app showed on its startup-error page, grouped by code, device and
// build, and the plain-English message and help link shown for each code. No personal data
// is held here: reports carry a code, device model, OS and app version only.

type Row = IncidentRow & { hasContact: boolean };

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");

export function StartupErrorsPanel() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [messages, setMessages] = useState<Record<string, MessageOverride>>({});
  const [loaded, setLoaded] = useState(false);
  const [code, setCode] = useState("");
  const [device, setDevice] = useState("");
  const [build, setBuild] = useState("");
  const [editCode, setEditCode] = useState("");
  const [draft, setDraft] = useState<MessageOverride>({ title: "", body: "", helpUrl: "" });
  const [saving, setSaving] = useState(false);

  const authed = useCallback(
    async (init?: RequestInit) => {
      if (!user) throw new Error("Not signed in");
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/startup-errors", {
        ...init,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Request failed");
      return data;
    },
    [user]
  );

  const load = useCallback(async () => {
    try {
      const d = await authed();
      setRows(d.incidents);
      setMessages(d.messages);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load");
    } finally {
      setLoaded(true);
    }
  }, [authed]);

  useEffect(() => {
    if (user) void load();
  }, [user, load]);

  const codes = useMemo(() => [...new Set(rows.map((r) => r.code))].sort(), [rows]);
  const devices = useMemo(() => [...new Set(rows.map((r) => r.device))].sort(), [rows]);
  const builds = useMemo(() => [...new Set(rows.map((r) => r.build))].sort(), [rows]);
  const groups = useMemo(
    () => groupIncidents(rows, { code: code || undefined, device: device || undefined, build: build || undefined }),
    [rows, code, device, build]
  );
  const recent = useMemo(
    () =>
      rows
        .filter((r) => (!code || r.code === code) && (!device || r.device === device) && (!build || r.build === build))
        .slice(0, 20),
    [rows, code, device, build]
  );

  function pick(c: string) {
    setEditCode(c);
    setDraft(messages[c] ?? { title: "", body: "", helpUrl: "" });
  }

  async function save() {
    if (!editCode) return;
    setSaving(true);
    try {
      const next = { ...messages, [editCode]: draft };
      const d = await authed({ method: "PUT", body: JSON.stringify({ messages: next }) });
      setMessages(d.messages);
      toast.success("Saved. Apps use it the next time they show this error.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }

  const sel = "h-9 rounded-md border border-border bg-background px-2 text-sm";

  return (
    <div className="space-y-8" data-testid="startup-errors-panel">
      <div>
        <h1 className="font-heading text-2xl font-semibold">Startup errors</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Errors the app showed instead of starting. Only a code, device model, system and app version are kept.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <select className={sel} value={code} onChange={(e) => setCode(e.target.value)} aria-label="Error code">
          <option value="">All codes</option>
          {codes.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className={sel} value={device} onChange={(e) => setDevice(e.target.value)} aria-label="Device">
          <option value="">All devices</option>
          {devices.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select className={sel} value={build} onChange={(e) => setBuild(e.target.value)} aria-label="Build">
          <option value="">All builds</option>
          {builds.map((c) => <option key={c}>{c}</option>)}
        </select>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-muted-foreground">
            <tr><th className="py-2 pr-4">Code</th><th className="pr-4">Device</th><th className="pr-4">Build</th><th className="pr-4">Reports</th><th className="pr-4">Times shown</th><th className="pr-4">First seen</th><th>Last seen</th></tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={`${g.code}|${g.device}|${g.build}`} className="border-t border-border/60">
                <td className="py-2 pr-4"><button className="underline" onClick={() => pick(g.code)}>{g.code}</button></td>
                <td className="pr-4">{g.device}</td><td className="pr-4">{g.build}</td>
                <td className="pr-4">{g.incidents}</td><td className="pr-4">{g.occurrences}</td>
                <td className="pr-4">{fmt(g.firstSeen)}</td><td>{fmt(g.lastSeen)}</td>
              </tr>
            ))}
            {loaded && groups.length === 0 && (
              <tr><td colSpan={7} className="py-6 text-muted-foreground">No reports yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {recent.length > 0 && (
        <div>
          <h2 className="font-semibold mb-2">Latest reports</h2>
          <ul className="space-y-2 text-sm">
            {recent.map((r) => (
              <li key={r.ref} className="rounded-lg border border-border/60 p-3">
                <div><strong>{r.ref}</strong> · {r.code} · {r.device} · {r.os} {r.osVersion} · app {r.appVersion} ({r.build}) · shown {r.count}×
                  {r.hasContact && <span className="ml-2 rounded bg-primary/15 px-1.5 py-0.5 text-xs">wrote in</span>}
                </div>
                {r.details && <div className="text-muted-foreground mt-1 break-words">{r.details}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-border/60 p-4 space-y-3">
        <h2 className="font-semibold">Message and help link per code</h2>
        <p className="text-sm text-muted-foreground">
          Leave everything empty to use the app&apos;s built-in wording. The app always keeps its own wording for when it is offline.
        </p>
        <input className={`${sel} w-full`} list="startup-codes" placeholder="Error code, e.g. OP-NETWORK" value={editCode} onChange={(e) => pick(e.target.value.toUpperCase())} />
        <datalist id="startup-codes">{codes.map((c) => <option key={c} value={c} />)}</datalist>
        <input className={`${sel} w-full`} placeholder="Heading" maxLength={80} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        <textarea className="w-full rounded-md border border-border bg-background p-2 text-sm" rows={3} maxLength={400} placeholder="Plain-English explanation" value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
        <input className={`${sel} w-full`} placeholder="Help link (https:// only; empty = the FAQ)" value={draft.helpUrl} onChange={(e) => setDraft({ ...draft, helpUrl: e.target.value })} />
        <Button onClick={save} disabled={!editCode || saving}>{saving ? "Saving…" : "Save"}</Button>
      </div>
    </div>
  );
}
