"use client";

// Settings → "Calls in this browser" (operator repo: docs/WEB_CALLING_PLAN.md, phase 0).
// One switch: notifications on, this browser registered for calls next to the phone.

import { useEffect, useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/hooks/useAuth";
import { openCallsSession, CallsSessionError } from "@/lib/calls/session";
import {
  browserCallsSupport,
  BrowserCallsError,
  disableBrowserCalls,
  enableBrowserCalls,
  phoneKind,
  rememberedEnabled,
  type BrowserCallsSupport,
} from "@/lib/calls/web-push";

type State =
  | { s: "checking" }
  | { s: "unavailable"; why: BrowserCallsSupport }
  | { s: "off" }
  | { s: "busy"; turningOn: boolean }
  | { s: "on" }
  | { s: "error"; message: string };

const SUPPORT_TEXT: Record<BrowserCallsSupport, string> = {
  ok: "",
  denied: "Notifications are blocked for this site. Allow them in your browser's site settings, then come back here.",
  ios_needs_home_screen: "On iPhone and iPad, a website can only ring once it is on your Home Screen:",
  unsupported: "This browser can't receive calls. Try Chrome, Edge, Firefox or Safari on a computer.",
};

function errorText(e: unknown): string {
  const reason = e instanceof CallsSessionError || e instanceof BrowserCallsError ? e.reason : "";
  switch (reason) {
    case "denied":
      return SUPPORT_TEXT.denied;
    case "no_profile":
      return "Sign in with your phone number to use calls in this browser.";
    case "multiple_matches":
      return "More than one account matches your sign-in. Please contact support.";
    case "account_deleted":
      return "This account is being deleted, so calls are off.";
    default:
      return "Couldn't turn calls on just now. Please try again.";
  }
}

/** What a phone's browser can do, said once under the switch (plan section 3). */
const PHONE_NOTE = {
  android:
    "On a phone, the Operator app is the best way to take calls: it rings even when the phone is locked. Here, a call rings while this page is open; otherwise you get a notification, which can be late while the phone sleeps.",
  ios: "On a phone, the Operator app is the best way to take calls: it rings even when the phone is locked. Here, a call rings while Operator is open; otherwise you get a notification, without a ringtone.",
} as const;

export function BrowserCallsCard() {
  const { user } = useAuth();
  const [state, setState] = useState<State>({ s: "checking" });
  const [phone, setPhone] = useState<"android" | "ios" | null>(null);
  useEffect(() => setPhone(phoneKind(navigator.userAgent)), []);
  // The quiet re-registration on opening the page. A switch-off must wait for it, or its
  // late answer would register this browser again after the switch-off removed it.
  const refreshing = useRef<Promise<unknown> | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const support = await browserCallsSupport();
      if (!live) return;
      if (support !== "ok") return setState({ s: "unavailable", why: support });
      const on = rememberedEnabled() && Notification.permission === "granted";
      setState(on ? { s: "on" } : { s: "off" });
      // Already on: register again quietly, so the backend knows this browser is still here.
      if (on && user) {
        refreshing.current = openCallsSession(user)
          .then((session) => enableBrowserCalls(session))
          .catch(() => {
            /* shown as on; the next visit tries again */
          });
        await refreshing.current;
      }
    })();
    return () => {
      live = false;
    };
  }, [user]);

  async function toggle(next: boolean) {
    if (!user) return;
    setState({ s: "busy", turningOn: next });
    try {
      if (refreshing.current) await refreshing.current;
      const session = await openCallsSession(user);
      if (next) await enableBrowserCalls(session);
      else await disableBrowserCalls(session);
      setState(next ? { s: "on" } : { s: "off" });
    } catch (e) {
      setState({ s: "error", message: errorText(e) });
    }
  }

  const checked = state.s === "on" || (state.s === "busy" && state.turningOn);
  const disabled = !user || state.s === "checking" || state.s === "busy" || state.s === "unavailable";

  return (
    <div className="bg-card rounded-2xl p-5 border border-border/60" data-testid="browser-calls-card">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="font-semibold text-sm text-foreground" id="browser-calls-label">Calls in this browser</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Ring this browser when someone calls you. Your phone still rings too.
          </p>
        </div>
        <Switch
          aria-labelledby="browser-calls-label"
          checked={checked}
          disabled={disabled}
          onCheckedChange={(v) => void toggle(v)}
          data-testid="browser-calls-switch"
        />
      </div>
      {state.s === "unavailable" && <p className="text-xs text-muted-foreground mt-3">{SUPPORT_TEXT[state.why]}</p>}
      {state.s === "unavailable" && state.why === "ios_needs_home_screen" && (
        <ol className="text-xs text-muted-foreground mt-2 list-decimal pl-5 space-y-1" data-testid="browser-calls-home-screen">
          <li>In Safari, tap Share (the square with an arrow).</li>
          <li>Tap Add to Home Screen, then Add.</li>
          <li>Open Operator from your Home Screen, sign in, and turn this on there.</li>
        </ol>
      )}
      {phone && (state.s !== "unavailable" || state.why === "ios_needs_home_screen") && (
        <p className="text-xs text-muted-foreground mt-3" data-testid="browser-calls-phone-note">
          {PHONE_NOTE[phone]}
        </p>
      )}
      {state.s === "error" && <p className="text-xs text-destructive mt-3" role="alert">{state.message}</p>}
      {state.s === "on" && (
        <p className="text-xs text-muted-foreground mt-3" data-testid="browser-calls-on">
          On. Keep a tab open to hear calls ring; with no tab open you get a notification.
        </p>
      )}
    </div>
  );
}
