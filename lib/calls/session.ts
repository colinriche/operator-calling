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

/** Opens (or reuses) the calls session for the signed-in website user. */
export async function openCallsSession(user?: User | null): Promise<CallsSession> {
  // A page opened straight after navigation runs before Auth has restored the sign-in.
  if (user === undefined) {
    await mainAuth.authStateReady();
    user = mainAuth.currentUser;
  }
  if (!user) throw new CallsSessionError("signed_out");
  const r = await postAction(user, { action: "resolveMobileAccount" });
  const account = callsAccountFrom(r.status, r.body, user.uid);
  if (account.kind === "error") throw new CallsSessionError(account.reason);
  if (account.kind === "same") return sessionOn(mainApp, false);
  const app = getApps().find((a) => a.name === CALLS_APP_NAME) ?? initializeApp(firebaseClientConfig(), CALLS_APP_NAME);
  const auth = getAuth(app);
  if (auth.currentUser?.uid !== account.uid) await signInWithCustomToken(auth, account.token);
  return sessionOn(app, true);
}

/** Signs the second app out (with the website sign-out). */
export async function closeCallsSession(): Promise<void> {
  const app = getApps().find((a) => a.name === CALLS_APP_NAME);
  if (app) await signOut(getAuth(app)).catch(() => {});
}
