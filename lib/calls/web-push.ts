// "Calls in this browser": this browser's push token, registered next to the phone's
// (backend: functions/web_push.js, actions registerWebPushToken / clearWebPushToken).
// The service worker (public/operator-calls-sw.js) receives the pushes: it hands them to
// any open tab and, with no tab in front, shows the ring as a notification.

import { deleteToken, getMessaging, getToken, isSupported } from "firebase/messaging";
import type { User } from "firebase/auth";
import { auth as mainAuth } from "@/lib/firebase";
import { closeCallsSession, openCallsSession, postAction, type CallsSession } from "./session";

export const SW_URL = "/operator-calls-sw.js";
const ENABLED_KEY = "operator.browserCalls";
/** The worker's notes, in Cache storage (it forgets its variables when it sleeps). */
const STATE_CACHE = "operator-calls-state";

export type BrowserCallsSupport =
  | "ok"
  | "denied" // the person blocked notifications for this site
  | "ios_needs_home_screen" // iPhone/iPad Safari: web push only from a Home Screen app
  | "unsupported"; // no service worker or push here

/** What this browser can do (pure part; tested). */
export function supportFrom(env: {
  hasServiceWorker: boolean;
  hasPush: boolean;
  hasNotification: boolean;
  permission: string | null;
  userAgent: string;
  standalone: boolean;
}): BrowserCallsSupport {
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && /Mobile\//.test(env.userAgent));
  if (ios && !env.standalone) return "ios_needs_home_screen";
  if (!env.hasServiceWorker || !env.hasPush || !env.hasNotification) return "unsupported";
  if (env.permission === "denied") return "denied";
  return "ok";
}

export async function browserCallsSupport(): Promise<BrowserCallsSupport> {
  if (typeof window === "undefined") return "unsupported";
  const nav = navigator as Navigator & { standalone?: boolean };
  const base = supportFrom({
    hasServiceWorker: "serviceWorker" in navigator,
    hasPush: "PushManager" in window,
    hasNotification: "Notification" in window,
    permission: "Notification" in window ? Notification.permission : null,
    userAgent: navigator.userAgent,
    standalone: nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true,
  });
  if (base !== "ok") return base;
  return (await isSupported().catch(() => false)) ? "ok" : "unsupported";
}

/** The phone this browser runs on, if any (phase 4: mobile web wording). */
export function phoneKind(userAgent: string): "android" | "ios" | null {
  if (/Android/.test(userAgent) && /Mobile/.test(userAgent)) return "android";
  if (/iPhone|iPod/.test(userAgent)) return "ios";
  return null;
}

/** Where to allow the microphone again, in this browser's words. */
export function microphoneHelp(userAgent: string): string {
  const phone = phoneKind(userAgent);
  if (phone === "android") return "Tap the icon beside the address, then Permissions, and allow the microphone. Then call again.";
  if (phone === "ios" || /iPad/.test(userAgent)) return "Open the iPhone's Settings, then Apps, Safari, Microphone, and allow it. Then call again.";
  if (/Firefox\//.test(userAgent)) return "Click the microphone icon in the address bar and allow it. Then call again.";
  return "Allow the microphone for this site in your browser's settings, then call again.";
}

/** The microphone would not start (in use, or the browser app itself not allowed it). */
export function microphoneBusyHelp(userAgent: string, again: "answer" | "call"): string {
  if (phoneKind(userAgent) === "android")
    return `Another app may be using it, or Chrome may not be allowed to (Android Settings, Apps, Chrome, Permissions, Microphone). Then ${again} again.`;
  return `Another app or tab is using it. Close that, then ${again} again.`;
}

/** A short, harmless browser label for the person's list of browsers ("Chrome on macOS"). */
export function browserLabel(userAgent: string): string {
  const name = /Edg\//.test(userAgent) ? "Edge" : /Firefox\//.test(userAgent) ? "Firefox" : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "Browser";
  const os = /Android/.test(userAgent) ? "Android" : /iPhone|iPad/.test(userAgent) ? "iOS" : /Mac OS X/.test(userAgent) ? "macOS" : /Windows/.test(userAgent) ? "Windows" : /Linux/.test(userAgent) ? "Linux" : "";
  return os ? `${name} on ${os}` : name;
}

/**
 * Whether calls are on in this browser. The setting is kept per account: it holds the website
 * uid that turned calls on, so a different account on this computer starts off. (An older
 * build stored "1": on for whoever; it is rewritten with the uid at the next registration.)
 */
export function rememberedEnabled(uid?: string): boolean {
  try {
    const v = localStorage.getItem(ENABLED_KEY);
    return !!v && (uid === undefined || v === "1" || v === uid);
  } catch {
    return false;
  }
}

function remember(on: boolean, uid?: string) {
  try {
    if (on) localStorage.setItem(ENABLED_KEY, uid || "1");
    else localStorage.removeItem(ENABLED_KEY);
  } catch {
    /* private window: the switch just starts off next time */
  }
}

async function registration(): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.register(SW_URL, { scope: "/" });
  await navigator.serviceWorker.ready;
  // A new version of the worker is picked up now, not on the browser's own schedule.
  void reg.update().catch(() => {});
  return reg;
}

/** A note for the worker (Cache storage): present = true, absent = false. */
async function workerNote(key: string, value: string | null): Promise<void> {
  try {
    const c = await caches.open(STATE_CACHE);
    if (value === null) await c.delete(key);
    else await c.put(key, new Response(value));
  } catch {
    /* no Cache storage here: the worker just has no note */
  }
}

async function pushToken(session: CallsSession): Promise<string> {
  const vapidKey = process.env.NEXT_PUBLIC_FIREBASE_VAPID_KEY || undefined;
  return getToken(getMessaging(session.app), { serviceWorkerRegistration: await registration(), ...(vapidKey ? { vapidKey } : {}) });
}

export class BrowserCallsError extends Error {
  constructor(readonly reason: "denied" | "unsupported" | "ios_needs_home_screen" | "register_failed") {
    super(`browser calls: ${reason}`);
  }
}

/**
 * Turns calls on in this browser: asks for notifications (this is the tap that also lets
 * the page play the ringtone later), registers the push token for the calls account.
 * Returns the device id the browser uses when it claims a call (`web:<hash>`).
 */
export async function enableBrowserCalls(session: CallsSession): Promise<{ device: string }> {
  const support = await browserCallsSupport();
  if (support !== "ok") throw new BrowserCallsError(support);
  if ((await Notification.requestPermission()) !== "granted") throw new BrowserCallsError("denied");
  const token = await pushToken(session);
  const r = await postAction(
    { getIdToken: () => session.idToken() },
    { action: "registerWebPushToken", token, browser: browserLabel(navigator.userAgent) },
  );
  if (r.status !== 200 || typeof r.body.device !== "string") throw new BrowserCallsError("register_failed");
  remember(true, mainAuth.currentUser?.uid);
  // The worker: ring again, and say which account this browser rings for.
  await workerNote("/__signedout", null);
  await workerNote("/__account", session.uid);
  return { device: r.body.device };
}

/** Turns calls off in this browser: the backend forgets this browser and the token is dropped. */
export async function disableBrowserCalls(session: CallsSession): Promise<void> {
  remember(false);
  try {
    const token = await pushToken(session);
    await postAction({ getIdToken: () => session.idToken() }, { action: "clearWebPushToken", token });
    await deleteToken(getMessaging(session.app));
  } catch {
    /* nothing registered here */
  }
}

/** sha256 hex, as the backend's tokenHash. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

let deviceCache: Promise<string> | null = null;

/**
 * This browser's claim id (`web:<sha256 of its push token>`, as registerWebPushToken returns
 * it). The backend leaves the claiming device out of the "answered elsewhere" push, so the
 * id must be exactly the registered token's hash.
 */
export function browserDevice(session: CallsSession): Promise<string> {
  deviceCache ??= pushToken(session)
    .then(async (t) => `web:${await sha256Hex(t)}`)
    .catch((e) => {
      deviceCache = null;
      throw e;
    });
  return deviceCache;
}

/** Pushes the service worker passes to open tabs. Returns the unsubscribe. */
export function onCallPushMessage(handler: (data: Record<string, string>) => void): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  const listener = (e: MessageEvent) => {
    const m = e.data as { source?: string; data?: Record<string, string> } | null;
    if (m && m.source === "operator-calls" && m.data) handler(m.data);
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}

/** Runs [steps] one after another, each given [ms]; never throws, so a sign-out cannot hang or fail on one. */
export async function runSteps(steps: { name: string; run: () => Promise<unknown> }[], ms: number): Promise<{ name: string; ok: boolean; why?: string }[]> {
  const out: { name: string; ok: boolean; why?: string }[] = [];
  for (const s of steps) {
    try {
      await Promise.race([s.run(), new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);
      out.push({ name: s.name, ok: true });
    } catch (e) {
      out.push({ name: s.name, ok: false, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/**
 * Before signing out: this browser stops ringing for the account. The worker is told first (local,
 * instant: it shows nothing from now on), then the backend forgets this browser and the push token
 * is dropped, then the calls account's own sign-in goes. The on setting stays, per account, so
 * signing back in as the same account turns calls on again. Each step gets 3 s.
 */
export async function releaseBrowserCalls(user: User): Promise<{ name: string; ok: boolean; why?: string }[]> {
  return runSteps(
    [
      { name: "worker", run: () => workerNote("/__signedout", "1") },
      {
        name: "unregister",
        run: async () => {
          if (!rememberedEnabled(user.uid)) return;
          const session = await openCallsSession(user);
          const token = await pushToken(session);
          await postAction({ getIdToken: () => session.idToken() }, { action: "clearWebPushToken", token });
          await deleteToken(getMessaging(session.app));
        },
      },
      { name: "calls session", run: () => closeCallsSession() },
    ],
    3000,
  );
}

/**
 * After a sign-in (or opening any page signed in): if calls were on for this account in this
 * browser, register again without a visit to Settings. Also after "Reset permissions" or a
 * browser that dropped the subscription.
 */
export async function registerAgain(user: User, log?: (s: string) => void): Promise<boolean> {
  try {
    if (!rememberedEnabled(user.uid)) return false;
    if ((await browserCallsSupport()) !== "ok" || Notification.permission !== "granted") return false;
    const session = await openCallsSession(user);
    if (!rememberedEnabled(user.uid)) return false; // switched off while this was under way
    await enableBrowserCalls(session);
    log?.("browser calls: registered again");
    return true;
  } catch (e) {
    log?.(`browser calls: could not register again (${e})`);
    return false;
  }
}
