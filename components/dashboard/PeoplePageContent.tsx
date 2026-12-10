"use client";

// People: the user's contacts with a Call button (calls from the website, phase 1).

import { useEffect, useState } from "react";
import { Phone, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCalls } from "@/components/calls/CallProvider";
import { openCallsSession } from "@/lib/calls/session";
import { called, loadPeople, type Person } from "@/lib/calls/people";

type State = { s: "loading" } | { s: "error" } | { s: "ready"; people: Person[] };

export function PeoplePageContent() {
  const { enabled, inCall, call } = useCalls();
  const [state, setState] = useState<State>({ s: "loading" });
  const [q, setQ] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const session = await openCallsSession();
        const people = await loadPeople(session.db, session.uid);
        if (live) setState({ s: "ready", people });
      } catch (e) {
        console.warn("[people] contacts not loaded:", (e as { code?: string; reason?: string }).code ?? (e as { reason?: string }).reason ?? e);
        if (live) setState({ s: "error" });
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const shown =
    state.s === "ready"
      ? state.people.filter((p) => !q.trim() || `${p.name ?? ""} ${p.username ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()))
      : [];

  return (
    <div className="max-w-3xl mx-auto">
      <h1 className="font-heading font-bold text-3xl text-foreground mb-2">People</h1>
      <p className="text-muted-foreground mb-8">Your contacts. Call them from this browser.</p>

      {state.s === "ready" && state.people.length > 0 && (
        <div className="mb-5 rounded-2xl border border-border/60 bg-card p-3">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search contacts"
            aria-label="Search contacts"
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground"
          />
        </div>
      )}

      {state.s === "loading" && (
        <div className="bg-card rounded-2xl p-4 border border-border/60 text-sm text-muted-foreground">Loading contacts...</div>
      )}
      {state.s === "error" && (
        <div className="bg-card rounded-2xl p-4 border border-border/60 text-sm text-muted-foreground">
          Couldn&apos;t load your contacts just now. Please try again.
        </div>
      )}
      {state.s === "ready" && state.people.length === 0 && (
        <div className="bg-card rounded-2xl p-4 border border-border/60 text-sm text-muted-foreground">
          No contacts yet. Add people in the Operator app and they&apos;ll show here.
        </div>
      )}

      <div className="space-y-3">
        {shown.map((p) => (
          <div key={p.id} data-person={p.id} className="bg-card rounded-2xl p-4 border border-border/60 flex items-center gap-4">
            <div className="w-10 h-10 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-sm shrink-0">
              {called(p, "?")[0]?.toUpperCase()}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-foreground truncate flex items-center gap-1.5">
                {called(p)}
                {p.favourite && <Star className="w-3.5 h-3.5 fill-current text-amber-500" aria-label="Favourite" />}
              </p>
              {p.name && p.username && <p className="text-xs text-muted-foreground truncate">@{p.username}</p>}
            </div>
            {enabled && (
              <Button size="sm" variant="outline" disabled={inCall} data-call-person={p.id} onClick={() => void call(p.id, called(p, "User"))}>
                <Phone className="w-4 h-4" />
                Call
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
