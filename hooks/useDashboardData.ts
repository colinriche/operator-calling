"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, getDocs, limit, orderBy, query, where, type Query } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { recall, remember } from "@/lib/page-cache";
import { useAuth } from "@/hooks/useAuth";
import { webCallsEnabled } from "@/lib/calls/flag";
import { historyAccountFor, openCallsSession } from "@/lib/calls/session";
import {
  callsFromCallbacks,
  callsFromHistory,
  callsFromScheduledGroupCalls,
  groupsFrom,
  notificationsFrom,
  statsFrom,
  type DashboardCallView,
  type DashboardGroupView,
  type DashboardNotificationView,
  type DashboardStats,
  type Row,
} from "@/lib/dashboard-data";

export type { DashboardCallView, DashboardGroupView, DashboardNotificationView, DashboardStats };

// The dashboard shows what the app writes (see lib/dashboard-data.ts): calls from
// callHistory (the app's Recent), scheduled group calls and callback requests;
// notifications from pending contact requests, group invites and callback asks;
// groups from memberIds. Each source is read on its own, so one refused or
// missing source leaves the others showing.

interface DashboardDataState {
  loading: boolean;
  error: string | null;
  stats: DashboardStats;
  upcomingCalls: DashboardCallView[];
  allCalls: DashboardCallView[];
  notifications: DashboardNotificationView[];
  groups: DashboardGroupView[];
}

const INITIAL_STATS: DashboardStats = { callsThisWeek: 0, hoursTalking: 0, groups: 0, pendingCallbacks: 0 };

const INITIAL_STATE: DashboardDataState = {
  loading: true,
  error: null,
  stats: INITIAL_STATS,
  upcomingCalls: [],
  allCalls: [],
  notifications: [],
  groups: [],
};

async function rows(q: Query, failures: string[], name: string): Promise<Row[]> {
  try {
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));
  } catch (err) {
    console.warn(`[dashboard] ${name} not loaded:`, (err as { code?: string }).code ?? err);
    failures.push(name);
    return [];
  }
}

const CACHE_KEY = "dashboard-data";

export function useDashboardData(): DashboardDataState {
  const { user, loading: authLoading } = useAuth();
  // Back on a dashboard page: show what it last showed, then refresh quietly.
  const [state, setState] = useState<DashboardDataState>(
    () => recall<DashboardDataState>(typeof window !== "undefined" ? auth.currentUser?.uid : null, CACHE_KEY) ?? INITIAL_STATE
  );

  useEffect(() => {
    let cancelled = false;

    async function load(uid: string) {
      const shown = recall<DashboardDataState>(uid, CACHE_KEY);
      if (shown) setState(shown);
      else setState((prev) => ({ ...prev, loading: true, error: null }));
      const failures: string[] = [];
      // Calls made in this browser as the app account are logged under that account.
      const mine = await historyAccountFor(uid, db, { enabled: webCallsEnabled(), open: () => openCallsSession() });
      if (cancelled) return;
      const [history, groupCalls, callbacks, requests, invites, groups] = await Promise.all([
        rows(
          query(collection(mine.db, "callHistory"), where("participants", "array-contains", mine.uid), orderBy("startedAt", "desc"), limit(100)),
          failures,
          "call history"
        ),
        rows(query(collection(db, "scheduledGroupCalls"), where("participantIds", "array-contains", uid)), failures, "group calls"),
        rows(query(collection(db, "callbackQueue"), where("targetUserId", "==", uid)), failures, "callbacks"),
        rows(
          query(collection(db, "friendRequests"), where("receiverId", "==", uid), where("status", "==", "pending")),
          failures,
          "contact requests"
        ),
        rows(
          query(collection(db, "group_invites"), where("inviteeId", "==", uid), where("status", "==", "pending")),
          failures,
          "group invites"
        ),
        rows(query(collection(db, "groups"), where("memberIds", "array-contains", uid)), failures, "groups"),
      ]);
      if (cancelled) return;

      const now = new Date();
      const allCalls = [
        ...callsFromHistory(mine.uid, history),
        ...callsFromScheduledGroupCalls(groupCalls, now),
        ...callsFromCallbacks(callbacks),
      ].sort((a, b) => b.sortAt.getTime() - a.sortAt.getTime());
      const upcomingCalls = allCalls
        .filter((c) => c.status === "upcoming" || c.status === "pending")
        .sort((a, b) => a.sortAt.getTime() - b.sortAt.getTime())
        .slice(0, 6);
      const groupViews = groupsFrom(uid, groups);

      const next: DashboardDataState = {
        loading: false,
        error: failures.length === 6 ? "Couldn't load your dashboard. Try again shortly." : null,
        stats: statsFrom(allCalls, groupViews, now),
        upcomingCalls,
        allCalls,
        notifications: notificationsFrom(requests, invites, callbacks, now.getTime()),
        groups: groupViews,
      };
      // A refresh where every source failed keeps what was already showing.
      if (shown && next.error) return;
      remember(uid, CACHE_KEY, next);
      setState(next);
    }

    if (authLoading) {
      setState((prev) => (prev === INITIAL_STATE || prev.loading ? { ...prev, loading: true, error: null } : prev));
      return () => { cancelled = true; };
    }
    if (!user) {
      setState({ ...INITIAL_STATE, loading: false });
      return () => { cancelled = true; };
    }
    void load(user.uid);
    return () => { cancelled = true; };
  }, [authLoading, user]);

  return useMemo(() => ({ ...state, stats: { ...INITIAL_STATS, ...state.stats } }), [state]);
}
