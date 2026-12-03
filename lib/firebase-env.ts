// ─── The Firebase project this site uses ─────────────────────────────────────
//
// One project, `operator-calling`, for everything: Auth, admin authority, users,
// groups, memberships, schedules, waitlist and outreach data. It is not
// selectable at runtime and there is no fallback to anywhere else.
//
// That is deliberate. This module previously chose between projects with
// NEXT_PUBLIC_FIREBASE_ENV and resolved server credentials through a chain of
// env-scoped names falling back to unsuffixed ones. Every one of those code
// paths was a way for the browser and the server to end up on *different*
// projects - tokens issued by one and verified against another, sign-ins that
// appear to work and then find no data. With a single hard-coded project that
// class of failure cannot be expressed.
//
// This says nothing about the mobile app, which has its own dev flavour and its
// own project. The app carries its config in lib/firebase_options.dart and reads
// nothing from here; what changed is only that *this website* can no longer be
// pointed anywhere but production.
//
// If a second project is ever genuinely needed here, add it as an explicit,
// tested code path - do not reintroduce a silent default or a fallback.
//
// The client config below is public by design: Firebase web config identifies a
// project, it does not grant access to it. Access is decided by Firestore and
// Storage rules and by Auth. The mobile app commits the same values in
// lib/firebase_options.dart. Server credentials are NOT here - those are real
// secrets and stay in the environment.

export interface FirebaseClientConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

// Read from the live project with `firebase apps:sdkconfig WEB`, not copied from
// documentation. `operator-calling` has exactly one web app.
const CLIENT_CONFIG: FirebaseClientConfig = {
  apiKey: "AIzaSyC_R2854WYyC5pYG7kvi_V6fN4qBemaiFI",
  authDomain: "operator-calling.firebaseapp.com",
  projectId: "operator-calling",
  storageBucket: "operator-calling.firebasestorage.app",
  messagingSenderId: "858295006183",
  appId: "1:858295006183:web:b4e7c6e6a59f5109394342",
  measurementId: "G-WPD40NB0LG",
};

// ─── The one explicit exception: local testing against the app's dev project ──
//
// The mobile app's dev flavour uses `webrtc-clone-dc88c`. Testing the website
// and the app together (shared users, groups, invites, scheduled calls) needs
// the website on that same project, on a developer's machine. It is chosen only
// by NEXT_PUBLIC_OPERATOR_WEB_PROJECT=dev, exactly, and only on a developer's
// machine or a Vercel preview (the dev website, from the `development` branch):
// Vercel production and other production builds refuse it, and any other value is an error
// rather than a silent fallback. Unset (or "prod") is operator-calling, as before.
// The browser and the server read the same NEXT_PUBLIC_ variable, so they always
// agree on the project. Server credentials must then be a dev service account.

export const PROJECT_SWITCH_VAR = "NEXT_PUBLIC_OPERATOR_WEB_PROJECT";

// `firebase apps:sdkconfig WEB` on webrtc-clone-dc88c (the app's dev project).
const DEV_CLIENT_CONFIG: FirebaseClientConfig = {
  apiKey: "AIzaSyBD27la_D0uLOYmat3UxjmGxt2jlUqS0-I",
  authDomain: "webrtc-clone-dc88c.firebaseapp.com",
  projectId: "webrtc-clone-dc88c",
  storageBucket: "webrtc-clone-dc88c.firebasestorage.app",
  messagingSenderId: "814468863288",
  appId: "1:814468863288:web:d615ec71bf63bffa8a9dcd",
};

/** Which project the switch names. Throws on anything but unset/"prod"/"dev". */
export function selectedProject(
  value: string | undefined = process.env.NEXT_PUBLIC_OPERATOR_WEB_PROJECT,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  // Vercel sets this ("production" / "preview" / "development") for the build and
  // inlines it for the browser too, so both sides read the same value.
  vercelEnv: string | undefined = process.env.NEXT_PUBLIC_VERCEL_ENV
): "prod" | "dev" {
  const v = (value ?? "").trim();
  if (v === "" || v === "prod") return "prod";
  if (v !== "dev") {
    throw new Error(`[firebase-env] ${PROJECT_SWITCH_VAR}="${v}" is not a project; use "dev" or leave it unset.`);
  }
  // The live site is always operator-calling. Vercel preview builds (the
  // `development` branch's dev website) may use dev; other production builds may not.
  if (vercelEnv === "production" || (nodeEnv === "production" && vercelEnv !== "preview")) {
    throw new Error(`[firebase-env] ${PROJECT_SWITCH_VAR}=dev is for local development and Vercel previews only; production uses operator-calling.`);
  }
  return "dev";
}

/** The web config, identical on server and client. */
export function firebaseClientConfig(): FirebaseClientConfig {
  return selectedProject() === "dev" ? DEV_CLIENT_CONFIG : CLIENT_CONFIG;
}

/**
 * The project this deployment reads and writes - safe on both server and
 * client. Anything naming the project (a Cloud Function URL, a stored
 * `groupProject` field) must derive it from here.
 */
export function firebaseProjectId(): string {
  return firebaseClientConfig().projectId;
}

// ─── Server credentials ──────────────────────────────────────────────────────

/** The names are fixed; nothing else is consulted if these are unset. */
export const CLIENT_EMAIL_VAR = "FIREBASE_CLIENT_EMAIL";
export const PRIVATE_KEY_VAR = "FIREBASE_PRIVATE_KEY";

export interface AdminCredentials {
  clientEmail: string | undefined;
  privateKey: string | undefined;
}

/**
 * The service-account credentials, which must belong to `firebaseProjectId()`
 * (`operator-calling`, or the dev project when the switch above selects it).
 *
 * Read on each call rather than at module scope: these are server-only, so
 * unlike the NEXT_PUBLIC_* values this file used to carry, they need no
 * build-time inlining and can be looked up lazily.
 */
export function adminCredentials(): AdminCredentials {
  return {
    clientEmail: process.env[CLIENT_EMAIL_VAR],
    privateKey: process.env[PRIVATE_KEY_VAR],
  };
}
