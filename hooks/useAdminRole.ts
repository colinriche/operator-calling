"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { auth } from "@/lib/firebase";
import { isFresh, recall, remember } from "@/lib/page-cache";
import type { AdminRole } from "@/lib/admins";

// ─── The caller's administrative role ────────────────────────────────────────
//
// Asks the server, because the answer lives in the `admins` collection in the
// production data project and no client reads that collection directly - it is
// the permission list.
//
// Replaces reading `profile.role` off the `user` document. That was wrong in
// two ways: the field is writable by paths that should not grant access, and a
// custom-token admin session often has no `user` document at all, so the flag
// silently came back undefined and hid controls from real super admins.
//
// This governs what the UI *offers*. It is not a security boundary - every
// route re-checks server-side, and must keep doing so.

interface AdminRoleState {
  role: AdminRole | null;
  /** The address the server resolved this session to; the `admins` record is keyed by it. */
  email: string | null;
  /** Always the `admins` collection (kept so callers can show it). */
  source: "admins" | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  loading: boolean;
}

interface KnownRole {
  role: AdminRole | null;
  email: string | null;
  source: "admins" | null;
}
const ROLE_KEY = "admin-role";
const ROLE_FRESH_MS = 60_000;

export function useAdminRole(): AdminRoleState {
  const { user, loading: authLoading } = useAuth();
  // Remembered for the tab, so menus don't wait on the server on every page.
  const [start] = useState(() => recall<KnownRole>(typeof window !== "undefined" ? auth.currentUser?.uid : null, ROLE_KEY));
  const [role, setRole] = useState<AdminRole | null>(start?.role ?? null);
  const [email, setEmail] = useState<string | null>(start?.email ?? null);
  const [source, setSource] = useState<"admins" | null>(start?.source ?? null);
  const [loading, setLoading] = useState(!start);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (authLoading) return;
      if (!user) {
        if (!cancelled) {
          setRole(null);
          setLoading(false);
        }
        return;
      }

      const known = recall<KnownRole>(user.uid, ROLE_KEY);
      if (known) {
        setRole(known.role);
        setEmail(known.email);
        setSource(known.source);
        setLoading(false);
        if (isFresh(user.uid, ROLE_KEY, ROLE_FRESH_MS)) return;
      }
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/admin/admins", {
          headers: { Authorization: `Bearer ${token}` },
        });
        // A 403 is a normal answer here: not an admin.
        const data = res.ok ? await res.json() : null;
        const next: KnownRole = {
          role: data?.you?.role ?? null,
          email: data?.you?.email ?? null,
          source: data?.you?.source ?? null,
        };
        // Only a real answer (200, or 403 = not an admin) is remembered.
        const answered = res.ok || res.status === 403;
        if (answered) remember(user.uid, ROLE_KEY, next);
        if (!cancelled && (answered || !known)) {
          setRole(next.role);
          setEmail(next.email);
          setSource(next.source);
        }
      } catch {
        if (!cancelled && !known) setRole(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [user, authLoading]);

  return {
    role,
    email,
    source,
    isAdmin: role === "admin" || role === "super_admin",
    isSuperAdmin: role === "super_admin",
    loading,
  };
}
