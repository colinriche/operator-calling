// The account calls run as (docs/WEB_CALLING_PLAN.md in the operator repo, phase 0).
//
// Callers ring a person by the uid the phone app uses (the "canonical" account), and the
// Firestore rules and pushes are keyed by it. A website sign-in by phone in the same
// Firebase project is usually that very uid. When it is not (an older link), the backend's
// resolveMobileAccount finds the account from the VERIFIED phone number or email on the
// sign-in token and returns a custom token for it; calls then run on a second Firebase app
// signed in with that token, so the website's own session is left exactly as it is.

import { getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, signInWithCustomToken, signOut, type Auth, type User } from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";
import mainApp, { auth as mainAuth } from "@/lib/firebase";
import { firebaseClientConfig, firebaseProjectId } from "@/lib/firebase-env";

export const CALLS_APP_NAME = "operator-calls";

export const functionsBaseUrl = () => `https://us-central1-${firebaseProjectId()}.cloudfunctions.net`;

export type CallsAccount =
  | { kind: "same"; uid: string }
  | { kind: "other"; uid: string; token: string }
  | { kind: "error"; reason: "no_profile" | "multiple_matches" | "account_deleted" | "unavailable" };

/** What resolveMobileAccount's answer means for calls (pure; tested). */
export function callsAccountFrom(status: number, body: unknown, webUid: string): CallsAccount {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status === 409) return { kind: "error", reason: "multiple_matches" };
  if (status === 403 && b.status === "account_deleted") return { kind: "error", reason: "account_deleted" };
  if (status !== 200) return { kind: "error", reason: "unavailable" };
  if (b.status === "not_found") return { kind: "error", reason: "no_profile" };
  if (b.status !== "found" || typeof b.canonicalUserId !== "string" || !b.canonicalUserId) {
    return { kind: "error", reason: "unavailable" };
  }
  if (b.canonicalUserId === webUid) return { kind: "same", uid: webUid };
  if (typeof b.token !== "string" || !b.token) return { kind: "error", reason: "unavailable" };
  return { kind: "other", uid: b.canonicalUserId, token: b.token };
}

export class CallsSessionError extends Error {
  constructor(readonly reason: string) {
    super(`calls session: ${reason}`);
  }
}

export interface CallsSession {
  /** The canonical uid: the one callers ring and the phone app uses. */
  uid: string;
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  /** True when calls run on the second app (the website login is a different uid). */
  separate: boolean;
  idToken(): Promise<string>;
}

function sessionOn(app: FirebaseApp, separate: boolean): CallsSession {
  const auth = getAuth(app);
  const user = auth.currentUser;
  if (!user) throw new CallsSessionError("signed_out");
  return {
    uid: user.uid,
    app,
    auth,
    db: getFirestore(app),
    separate,
    idToken: () => user.getIdToken(),
  };
}

/** POSTs an action to sendFcmMessage as [user]. */
export async function postAction(user: Pick<User, "getIdToken">, body: Record<string, unknown>) {
  const r = await fetch(`${functionsBaseUrl()}/sendFcmMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(body),
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, body: json as Record<string, unknown> };
}

// Which account this browser's sign-in runs calls as, remembered between pages: a page opened
// from a call notification then opens its session without waiting for resolveMobileAccount
// (the function that just sent the push; a second request to it can start a cold instance,
// 3-5 s). Only the uids, never a token; checked again in the background on every use.
const REMEMBERED_KEY = "operator-calls-account";
export type RememberedAccount = { webUid: string; kind: "same" | "other"; uid: string };

/** The remembered account for [webUid] in [raw] (pure; tested). */
export function rememberedAccountFrom(raw: string | null, webUid: string): RememberedAccount | null {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<RememberedAccount> | null;
    if (!v || v.webUid !== webUid || (v.kind !== "same" && v.kind !== "other") || typeof v.uid !== "string" || !v.uid) return null;
    if (v.kind === "same" && v.uid !== webUid) return null;
    return { webUid, kind: v.kind, uid: v.uid };
  } catch {
    return null;
  }
}

function remember(webUid: string, account: CallsAccount) {
  try {
    if (account.kind === "error") localStorage.removeItem(REMEMBERED_KEY);
    else localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ webUid, kind: account.kind, uid: account.uid }));
  } catch {}
}

async function resolve(user: User): Promise<CallsAccount> {
  const r = await postAction(user, { action: "resolveMobileAccount" });
  const account = callsAccountFrom(r.status, r.body, user.uid);
  remember(user.uid, account);
  return account;
}

const callsApp = () => getApps().find((a) => a.name === CALLS_APP_NAME) ?? initializeApp(firebaseClientConfig(), CALLS_APP_NAME);

/** Opens (or reuses) the calls session for the signed-in website user. */
export async function openCallsSession(user?: User | null, log?: (s: string) => void): Promise<CallsSession> {
  // A page opened straight after navigation runs before Auth has restored the sign-in.
  if (user === undefined) {
    const t0 = Date.now();
    await mainAuth.authStateReady();
    user = mainAuth.currentUser;
    log?.(`sign-in restored in ${Date.now() - t0} ms`);
  }
  if (!user) throw new CallsSessionError("signed_out");
  let known: RememberedAccount | null = null;
  try {
    known = rememberedAccountFrom(localStorage.getItem(REMEMBERED_KEY), user.uid);
  } catch {}
  if (known) {
    const webUser = user;
    const recheck = () => void resolve(webUser).catch(() => {});
    log?.(`calls account remembered (${known.kind})`);
    if (known.kind === "same") {
      recheck();
      return sessionOn(mainApp, false);
    }
    // The second app keeps its own sign-in between pages.
    const auth = getAuth(callsApp());
    await auth.authStateReady();
    if (auth.currentUser?.uid === known.uid) {
      recheck();
      return sessionOn(auth.app, true);
    }
  }
  const account = await resolve(user);
  if (account.kind === "error") throw new CallsSessionError(account.reason);
  if (account.kind === "same") return sessionOn(mainApp, false);
  const auth = getAuth(callsApp());
  if (auth.currentUser?.uid !== account.uid) await signInWithCustomToken(auth, account.token);
  return sessionOn(auth.app, true);
}

/** Signs the second app out (with the website sign-out). */
export async function closeCallsSession(): Promise<void> {
  try {
    localStorage.removeItem(REMEMBERED_KEY);
  } catch {}
  const app = getApps().find((a) => a.name === CALLS_APP_NAME);
  if (app) await signOut(getAuth(app)).catch(() => {});
}

/**
 * Where this sign-in's call history is. A website sign-in that calls as an app account of the
 * same number (another uid) has its calls logged under that account, and only the calls
 * session may read them. Anything else (web calls off, the same uid, no session): the
 * sign-in's own.
 */
export async function historyAccountFor<D>(
  webUid: string,
  own: D,
  d: { enabled: boolean; open: () => Promise<{ uid: string; db: D }>; timeoutMs?: number },
): Promise<{ uid: string; db: D }> {
  if (!d.enabled) return { uid: webUid, db: own };
  try {
    const s = await Promise.race([
      d.open(),
      new Promise<never>((_, no) => setTimeout(() => no(new Error("timed out")), d.timeoutMs ?? 8000)),
    ]);
    return s.uid && s.uid !== webUid ? { uid: s.uid, db: s.db } : { uid: webUid, db: own };
  } catch {
    return { uid: webUid, db: own };
  }
}
