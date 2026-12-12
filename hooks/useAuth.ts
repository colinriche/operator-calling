"use client";

import { useEffect, useState, useCallback } from "react";
import { onAuthStateChanged, signOut, User } from "firebase/auth";
import { doc, getDoc, collection, query, where, getDocs } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { webCallsEnabled } from "@/lib/calls/flag";
import { markSignedIn, markSignedOut } from "@/lib/session-cookie";
import { forgetAll, isFresh, recall, remember } from "@/lib/page-cache";
import type { UserProfile } from "@/types";

interface AuthState {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  /** True when the web account is linked to a mobile app account (has a systemName) */
  isLinked: boolean;
  /** Firestore `user` document backing this session; can differ from Firebase Auth uid for linked accounts. */
  profileDocId: string | null;
  /** Call after linking to refresh profile state */
  refreshProfile: () => Promise<void>;
}

/**
 * Link this account into any community group it registered interest in before
 * having an account.
 *
 * Fire-and-forget, once per tab: a community group activates on demonstrated
 * demand, mostly from people without accounts, so signing up later is the
 * moment they can actually be admitted. Failures are silent by design - this
 * must never interfere with signing in.
 */
async function claimWaitlistGroups(u: User): Promise<void> {
  try {
    const key = `operator_waitlist_claimed_${u.uid}`;
    if (window.sessionStorage.getItem(key)) return;
    window.sessionStorage.setItem(key, "1");

    const token = await u.getIdToken();
    await fetch("/api/waitlist/claim", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    /* best effort */
  }
}

interface ProfileResult {
  profile: UserProfile | null;
  profileDocId: string | null;
  isLinked: boolean;
}

const NO_PROFILE: ProfileResult = { profile: null, profileDocId: null, isLinked: false };
const PROFILE_KEY = "auth-profile";
// Every page and several components use this hook; one lookup a minute is plenty.
const PROFILE_FRESH_MS = 60_000;

/** Finds the `user` document behind this sign-in, or "archived". */
async function fetchProfile(u: User): Promise<ProfileResult | "archived"> {
  try {
    const hasLinkedMarker = (p: UserProfile, uid: string) => {
      const aliases = (p as UserProfile & { linkedWebUids?: unknown }).linkedWebUids;
      return Boolean(
        p.systemName ||
        p.linkedSystemName ||
        p.linkedWebUid === uid ||
        (Array.isArray(aliases) && aliases.includes(uid))
      );
    };
    const found = (docId: string, p: UserProfile, linked: boolean): ProfileResult | "archived" =>
      p.archived === true ? "archived" : { profile: p, profileDocId: docId, isLinked: linked };

    // 1. Prefer explicit alias links. Phone auth can create a new Firebase UID,
    // so linked accounts may not live at user/{auth.uid}.
    const linkedArrayQ = await getDocs(
      query(collection(db, "user"), where("linkedWebUids", "array-contains", u.uid))
    );
    if (!linkedArrayQ.empty) {
      const docSnap = linkedArrayQ.docs[0];
      return found(docSnap.id, docSnap.data() as UserProfile, true);
    }

    const linkedQ = await getDocs(
      query(collection(db, "user"), where("linkedWebUid", "==", u.uid))
    );
    if (!linkedQ.empty) {
      const docSnap = linkedQ.docs[0];
      return found(docSnap.id, docSnap.data() as UserProfile, true);
    }

    // 1. Try direct UID lookup
    const snap = await getDoc(doc(db, "user", u.uid));
    if (snap.exists()) {
      const p = snap.data() as UserProfile;
      const aliases = (p as UserProfile & { linkedWebUids?: unknown }).linkedWebUids;
      const directLooksLikeStub = !(
        p.systemName ||
        p.linkedSystemName ||
        p.linkedWebUid ||
        aliases ||
        p.role ||
        p.displayName ||
        p.name ||
        p.phoneNumber
      );
      if (!directLooksLikeStub) return found(snap.id, p, hasLinkedMarker(p, u.uid));
    }

    // 2. No profile by alias or uid. An email address is deliberately NOT used
    // to look for one: sharing an email is not proof that two accounts are the
    // same person (docs/phone-first-auth.md). A phone sign-in is matched to its
    // app profile by /api/account/resolve, from the verified number.

    // 3. Brand new web-only account - no Firestore doc yet
    return NO_PROFILE;
  } catch {
    return NO_PROFILE;
  }
}

// One lookup at a time per person, shared by every component that asks.
const inflight = new Map<string, Promise<ProfileResult | "archived">>();
function lookupProfile(u: User): Promise<ProfileResult | "archived"> {
  const running = inflight.get(u.uid);
  if (running) return running;
  const p = fetchProfile(u).finally(() => inflight.delete(u.uid));
  inflight.set(u.uid, p);
  return p;
}

export function useAuth(): AuthState {
  // Coming back to a page in the same tab: start signed in, with the profile
  // already known, instead of "loading" while it is looked up again.
  const startUser = typeof window !== "undefined" ? auth.currentUser : null;
  const start = recall<ProfileResult>(startUser?.uid, PROFILE_KEY);
  const [user, setUser] = useState<User | null>(start ? startUser : null);
  const [profile, setProfile] = useState<UserProfile | null>(start?.profile ?? null);
  const [profileDocId, setProfileDocId] = useState<string | null>(start?.profileDocId ?? null);
  const [loading, setLoading] = useState(!start);
  const [isLinked, setIsLinked] = useState(start?.isLinked ?? false);

  const apply = useCallback(async (u: User, r: ProfileResult | "archived") => {
    if (r === "archived") {
      forgetAll();
      if (webCallsEnabled()) await import("@/lib/calls/web-push").then((m) => m.releaseBrowserCalls(u)).catch(() => undefined);
      await signOut(auth);
      return;
    }
    remember(u.uid, PROFILE_KEY, r);
    setProfile(r.profile);
    setProfileDocId(r.profileDocId);
    setIsLinked(r.isLinked);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      // Set before anything below can redirect: a page that sends a signed-out
      // visitor to /login must not find a stale marker there, or the proxy
      // would bounce them straight back.
      if (u) markSignedIn();
      else markSignedOut();
      if (!u) {
        forgetAll();
        setProfile(null);
        setProfileDocId(null);
        setIsLinked(false);
        setLoading(false);
        return;
      }
      void claimWaitlistGroups(u);
      const known = recall<ProfileResult>(u.uid, PROFILE_KEY);
      if (known) {
        // Show what we have now; look again quietly if it is over a minute old.
        await apply(u, known);
        setLoading(false);
        if (!isFresh(u.uid, PROFILE_KEY, PROFILE_FRESH_MS)) void lookupProfile(u).then((r) => apply(u, r));
        return;
      }
      await apply(u, await lookupProfile(u));
      setLoading(false);
    });
    return () => unsubscribe();
  }, [apply]);

  const refreshProfile = useCallback(async () => {
    if (user) await apply(user, await fetchProfile(user));
  }, [user, apply]);

  return { user, profile, loading, isLinked, profileDocId, refreshProfile };
}
