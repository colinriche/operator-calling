"use client";

// Calls from the website (operator repo: docs/WEB_CALLING_PLAN.md, phase 1: outgoing).
// One call at a time, kept while the user moves around the dashboard: the call bar docks at
// the bottom of every dashboard page. Refusals are worded as the app words them
// (social_common.dart callPerson).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Mic, MicOff, PhoneOff } from "lucide-react";
import { webCallsEnabled } from "@/lib/calls/flag";
import { openCallsSession, CallsSessionError, type CallsSession } from "@/lib/calls/session";
import { CallBackend } from "@/lib/calls/call-backend";
import { OutgoingCall, type CallView } from "@/lib/calls/coordinator";
import { createRingback } from "@/lib/calls/ringback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface CallsContext {
  /** Calling from this browser is available (flag on). */
  enabled: boolean;
  /** A call is live (one at a time). */
  inCall: boolean;
  call(uid: string, name?: string): Promise<void>;
}

const Ctx = createContext<CallsContext>({ enabled: false, inCall: false, call: async () => {} });

export const useCalls = () => useContext(Ctx);

/** The refusal text for a session that could not open (as the settings card words it). */
function sessionText(e: unknown): string {
  const reason = e instanceof CallsSessionError ? e.reason : "";
  if (reason === "no_profile") return "Sign in with your phone number to call from this browser.";
  if (reason === "account_deleted") return "This account is being deleted, so calls are off.";
  return "Couldn't start the call just now. Please try again.";
}

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

export function CallProvider({ children }: { children: React.ReactNode }) {
  const enabled = useMemo(() => webCallsEnabled(), []);
  const [view, setView] = useState<CallView | null>(null);
  const [dnd, setDnd] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const audio = useRef<HTMLAudioElement>(null);
  const current = useRef<OutgoingCall | null>(null);
  const starting = useRef(false);
  const dismiss = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!view || view.state.phase === "ended") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [view]);

  // Closing the tab mid-call: hang up, so the other side is not left waiting for the heartbeat.
  useEffect(() => {
    const onUnload = () => current.current?.hangup();
    window.addEventListener("pagehide", onUnload);
    return () => window.removeEventListener("pagehide", onUnload);
  }, []);

  const onView = useCallback((v: CallView) => {
    setView(v);
    if (v.state.phase === "ended") {
      if (dismiss.current) clearTimeout(dismiss.current);
      // "Call ended" stays readable briefly; a reason ("No answer") gets longer (call_overlay.dart).
      const reason = v.status !== "Call ended";
      dismiss.current = setTimeout(() => {
        current.current = null;
        setView(null);
      }, reason ? 2500 : 1500);
    }
  }, []);

  const call = useCallback(
    async (uid: string, name?: string) => {
      if (!enabled) return;
      if (current.current || starting.current) {
        toast("You are already in a call");
        return;
      }
      starting.current = true;
      try {
        let session: CallsSession;
        try {
          session = await openCallsSession();
        } catch (e) {
          toast(sessionText(e));
          return;
        }
        const log = process.env.NODE_ENV !== "production" ? (s: string) => console.info(`[OpCall] ${s}`) : undefined;
        const backend = new CallBackend(session.db, session.uid, session.idToken, (s) => log?.(s));
        const checked = await backend.check(uid);
        const who = name || "User";
        switch (checked.status) {
          case "notAllowed":
            // Your own account is restricted (api.dart ownAccountRestricted): the app's dialog title.
            if (checked.code === "account_banned" || checked.code === "account_suspended") {
              toast(checked.code === "account_banned" ? "Account disabled" : "Account suspended", { description: checked.message });
            } else {
              toast(checked.message ?? "This person isn't available right now.");
            }
            return;
          case "busy":
            toast(`${who} is busy`);
            return;
          case "doNotDisturb":
            setDnd(who);
            return;
          case "invalid":
            toast("User not found");
            return;
        }
        const c = new OutgoingCall(
          {
            db: session.db,
            myUid: session.uid,
            idToken: session.idToken,
            remoteAudio: audio.current!,
            onView,
            log,
            ringback: createRingback(),
          },
          checked.callee,
        );
        current.current = c;
        // For the rig (dev only): the live call, to read its audio stats.
        if (process.env.NODE_ENV !== "production" || enabled) {
          (window as unknown as { __operatorCall?: OutgoingCall }).__operatorCall = c;
        }
        setView(c.view());
        const started = await c.start();
        if (started === "microphone") {
          toast("Operator can't use your microphone", { description: "Allow the microphone for this site in your browser's settings, then call again." });
        } else if (started === "unreachable") {
          toast("Could not reach user. They may need to open the app.");
        } else if (started === "transport") {
          toast("Couldn't start the call just now. Please try again.");
        }
      } finally {
        starting.current = false;
      }
    },
    [enabled, onView],
  );

  const ctx = useMemo<CallsContext>(() => ({ enabled, inCall: !!view, call }), [enabled, view, call]);
  const live = view && view.state.phase !== "ended" && view.state.phase !== "ending";

  return (
    <Ctx.Provider value={ctx}>
      {children}
      <audio ref={audio} autoPlay playsInline className="hidden" />
      {view && (
        <div
          data-call-bar
          data-call-phase={view.state.phase}
          data-call-status={view.status}
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-0 z-50 px-4 pb-4 md:pl-72"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-4 rounded-2xl border border-border/60 bg-card p-4 shadow-lg">
            <div className="w-10 h-10 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-sm shrink-0">
              {view.callee.name[0]}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-foreground truncate">{view.callee.name}</p>
              <p className="text-xs text-muted-foreground" data-call-status-text>
                {view.status}
                {view.state.phase === "connected" && view.connectedAt ? ` · ${clock(now - view.connectedAt)}` : ""}
              </p>
            </div>
            {live && (
              <>
                <Button
                  variant="outline"
                  size="icon"
                  aria-pressed={view.muted}
                  aria-label={view.muted ? "Unmute" : "Mute"}
                  data-call-mute
                  onClick={() => current.current?.setMuted(!view.muted)}
                >
                  {view.muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </Button>
                <Button
                  variant="destructive"
                  size="icon"
                  aria-label="End call"
                  data-call-end
                  onClick={() => current.current?.hangup()}
                >
                  <PhoneOff className="w-4 h-4" />
                </Button>
              </>
            )}
          </div>
        </div>
      )}
      <Dialog open={dnd !== null} onOpenChange={(o) => !o && setDnd(null)}>
        <DialogContent data-dnd-dialog>
          <DialogHeader>
            <DialogTitle>Do Not Disturb</DialogTitle>
            <DialogDescription>
              {dnd} has Do Not Disturb enabled.
              <br />
              They are not accepting calls right now.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setDnd(null)}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  );
}
