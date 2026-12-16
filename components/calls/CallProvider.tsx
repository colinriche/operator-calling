"use client";

// Calls from the website (operator repo: docs/WEB_CALLING_PLAN.md; phase 1 outgoing, phase 2
// incoming with the tab open). One call at a time, kept while the user moves around the
// dashboard: the call bar docks at the bottom of every dashboard page. Refusals are worded as
// the app words them (social_common.dart callPerson).
//
// Incoming: the service worker passes each call push to the open tabs. One tab rings (a Web
// Lock per call; the tab in front tries first), with Answer and Decline in the bar.
// With no tab open (phase 3), the service worker's notification opens /dashboard/calls with
// the call in its query: the page checks the call still rings, then rings (or answers, from
// the notification's Answer button); a call that is over shows why ("Missed call").

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { webCallsEnabled } from "@/lib/calls/flag";
import { openCallsSession, CallsSessionError, type CallsSession } from "@/lib/calls/session";
import { CallBackend } from "@/lib/calls/call-backend";
import { IncomingCall, OutgoingCall, type CallView, type WebCall } from "@/lib/calls/coordinator";
import { createRingback, createRingtone } from "@/lib/calls/ringback";
import { AudioKeeper } from "@/lib/calls/audio-keeper";
import { decodeCallPush, openedRingFrom, openedVerdict, ringIsStale, type OpenedRing } from "@/lib/calls/push";
import { doc, getDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import { auth as mainAuth } from "@/lib/firebase";
import { browserDevice, microphoneBusyHelp, microphoneHelp, onCallPushMessage, registerAgain, rememberedEnabled } from "@/lib/calls/web-push";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/** The [OpCall] log: on in development, and in a build made for the rig (NEXT_PUBLIC_CALL_LOG=1). */
const CALL_LOG = process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_CALL_LOG === "1";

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

/** Answers [c], saying what stopped it (a refused microphone, a transport that would not start). */
async function acceptWithToasts(c: IncomingCall) {
  const r = await c.accept();
  if (r === "microphoneBusy") {
    toast("Operator couldn't start your microphone", { description: microphoneBusyHelp(navigator.userAgent, "answer") });
  } else if (r === "microphone") {
    toast("Operator can't use your microphone", { description: microphoneHelp(navigator.userAgent) });
  } else if (r === "transport") {
    toast("Couldn't start the call just now. Please try again.");
  }
}

/** What a page opened from a call notification does once the call is found ringing. */
type OnArrival = "answer" | "decline" | null;

const OPENED_TEXT = { missed: "Missed call", answeredElsewhere: "Answered on another device", declinedElsewhere: "Declined on another device", otherAccount: "This call was for another account" } as const;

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
  const current = useRef<WebCall | null>(null);
  const ringtone = useRef<ReturnType<typeof createRingtone> | null>(null);
  const starting = useRef(false);
  const dismiss = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A call opened from the notification: its call id (no second notification for it), and
  // what to say when it was already over.
  const opened = useRef<string | null>(null);
  const [notice, setNotice] = useState<{ name: string; imageUrl?: string; text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (!view || view.state.phase === "ended") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [view]);

  // Closing the tab mid-call: hang up, so the other side is not left waiting for the heartbeat.
  // Not while it rings: the user's phone may still answer.
  // The page's own hang-up is a chain of network steps a closing tab does not finish (the
  // busy flag stayed set and the room alive), so a small beacon also asks the server to end
  // this user's call. It needs a sign-in token ready in advance: a closing page cannot wait
  // for one. Kept fresh while a call is live.
  const closeToken = useRef<string | null>(null);
  const callLive = view !== null && view.state.phase !== "ended";
  useEffect(() => {
    if (!callLive) { closeToken.current = null; return; }
    let stop = false;
    const refresh = () => mainAuth.currentUser?.getIdToken().then((t) => { if (!stop) closeToken.current = t; }).catch(() => {});
    refresh();
    const t = setInterval(refresh, 20 * 60_000);
    return () => { stop = true; clearInterval(t); };
  }, [callLive]);

  useEffect(() => {
    const onUnload = () => {
      const c = current.current;
      if (c?.view().state.phase === "ringing") return;
      if (c && closeToken.current) {
        try {
          navigator.sendBeacon("/api/calls/end-on-close", JSON.stringify({ token: closeToken.current, roomId: c.roomId, callId: c.callId }));
        } catch { /* the in-page hang-up below is still tried */ }
      }
      c?.hangup();
    };
    window.addEventListener("pagehide", onUnload);
    return () => window.removeEventListener("pagehide", onUnload);
  }, []);

  const onView = useCallback((v: CallView) => {
    setView(v);
    if (v.state.phase === "ended") {
      if (dismiss.current) clearTimeout(dismiss.current);
      // "Call ended" stays readable briefly; a reason ("No answer") gets longer (call_overlay.dart).
      // "Declined" longest: a page opened by the notification's Decline shows nothing else.
      const reason = v.status !== "Call ended";
      dismiss.current = setTimeout(() => {
        current.current = null;
        setView(null);
      }, v.status === "Declined" ? 4000 : reason ? 2500 : 1500);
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
        const log = CALL_LOG ? (s: string) => console.info(`[OpCall] ${s}`) : undefined;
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
            tone: createRingback(),
          },
          checked.callee,
        );
        current.current = c;
        // For the rig (dev only): the live call, to read its audio stats.
        if (CALL_LOG || enabled) {
          (window as unknown as { __operatorCall?: WebCall }).__operatorCall = c;
        }
        setView(c.view());
        const started = await c.start();
        if (started === "microphoneBusy") {
          toast("Operator couldn't start your microphone", { description: microphoneBusyHelp(navigator.userAgent, "call") });
        } else if (started === "microphone") {
          toast("Operator can't use your microphone", { description: microphoneHelp(navigator.userAgent) });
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

  // Signed in (or opening a page signed in) with calls on for this account in this browser: this
  // browser registers again, so signing out and back in, a dropped subscription or a new
  // worker needs no visit to Settings. Another account on this computer stays off.
  useEffect(() => {
    if (!enabled) return;
    const log = CALL_LOG ? (s: string) => console.info(`[OpCall] ${s}`) : undefined;
    return onAuthStateChanged(mainAuth, (u) => {
      if (u) void registerAgain(u, log);
    });
  }, [enabled]);

  // Incoming calls (phase 2): only in a browser that turned calls on (Settings).
  const ended = useRef(new Map<string, () => void>());
  useEffect(() => {
    if (!enabled || !rememberedEnabled()) return;
    const log = CALL_LOG ? (s: string) => console.info(`[OpCall] ${s}`) : undefined;

    const ringHere = async (p: Extract<ReturnType<typeof decodeCallPush>, { kind: "ring" }>, now: OnArrival = null) => {
      let session: CallsSession;
      try {
        session = await openCallsSession();
      } catch (e) {
        log?.(`incoming ${p.callId.slice(0, 8)} not rung: no calls session (${e})`);
        return;
      }
      if (current.current || starting.current) {
        log?.(`incoming ${p.callId.slice(0, 8)} not rung: already in a call`);
        return;
      }
      const backend = new CallBackend(session.db, session.uid, session.idToken, (s) => log?.(s));
      const tone = (ringtone.current = createRingtone(() => log?.(`incoming ${p.callId.slice(0, 8)}: ringtone audible after a click on the page`)));
      const c = new IncomingCall(
        { db: session.db, myUid: session.uid, idToken: session.idToken, remoteAudio: audio.current!, onView, log, tone },
        {
          callId: p.callId,
          roomId: p.roomId,
          caller: { uid: p.callerId, name: p.callerName, username: p.callerUsername, imageUrl: p.callerImageUrl, hasVoip: false },
        },
        () => browserDevice(session),
        () => backend.hasPhone(),
      );
      current.current = c;
      (window as unknown as { __operatorCall?: WebCall }).__operatorCall = c;
      c.ring();
      if (now === "answer") {
        log?.(`incoming ${p.callId.slice(0, 8)}: answered from the notification`);
        void acceptWithToasts(c);
      } else if (now === "decline") {
        log?.(`incoming ${p.callId.slice(0, 8)}: declined from the notification`);
        void c.decline();
      }
      // Held until this call is over, so no other tab rings for it.
      await new Promise<void>((done) => ended.current.set(p.callId, done));
    };

    const onPush = (data: Record<string, string>) => {
      const p = decodeCallPush(data);
      if (p.kind === "end") {
        const c = current.current;
        if (c instanceof IncomingCall && c.callId === p.callId) {
          const elsewhere = p.answeredElsewhere ? "answered" : p.declinedElsewhere ? "declined" : null;
          log?.(`end push for ${p.callId.slice(0, 8)}${elsewhere ? `: ${elsewhere} on another device` : ""}`);
          c.remoteEnd(elsewhere);
        }
        return;
      }
      if (p.kind !== "ring") return;
      if (ringIsStale(p, Date.now())) {
        log?.(`incoming ${p.callId.slice(0, 8)} not rung: stale`);
        return;
      }
      ringOnce(p, null);
    };

    // One tab rings: a Web Lock per call; the tab in front tries first, a hidden tab waits.
    const ringOnce = (p: Extract<ReturnType<typeof decodeCallPush>, { kind: "ring" }>, now: OnArrival) => {
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      const wait = document.visibilityState === "visible" ? 0 : 400;
      setTimeout(() => {
        if (locks) {
          void locks.request(`operator-ring-${p.callId}`, { ifAvailable: true }, async (lock) => {
            if (!lock) return log?.(`incoming ${p.callId.slice(0, 8)}: another tab rings`);
            await ringHere(p, now);
          });
        } else if (document.visibilityState === "visible") {
          // No Web Locks: only a tab in front rings.
          void ringHere(p, now);
        }
      }, wait);
    };

    // Opened from the notification (no tab was open): check the call still rings first.
    const openFromNotification = async (r: OpenedRing) => {
      opened.current = r.callId;
      const id = r.callId.slice(0, 8);
      log?.(`incoming ${id}: opened from the notification${r.answer ? " (Answer)" : r.decline ? " (Decline)" : ""}`);
      let verdict: ReturnType<typeof openedVerdict>;
      try {
        const t0 = Date.now();
        const session = await openCallsSession(undefined, (m) => log?.(`incoming ${id}: ${m}`));
        const t1 = Date.now();
        // Signed in as someone else (a shared computer): the call is not this account's to take.
        if (r.to && r.to !== session.uid) {
          log?.(`incoming ${id}: rang for another account: not answering`);
          setNotice({ name: r.callerName, imageUrl: r.callerImageUrl, text: OPENED_TEXT.otherAccount });
          return;
        }
        const snap = await getDoc(doc(session.db, "room", r.roomId));
        verdict = openedVerdict(snap.exists() ? snap.data() : null, r.sentAt, Date.now());
        log?.(`incoming ${id}: checked (session ${t1 - t0} ms, room ${Date.now() - t1} ms): ${verdict}`);
      } catch (e) {
        log?.(`incoming ${id}: could not check the call (${e}): not rung`);
        verdict = "missed";
      }
      if (verdict !== "ring") {
        log?.(`incoming ${id}: over before it was opened (${verdict})`);
        setNotice({ name: r.callerName, imageUrl: r.callerImageUrl, text: OPENED_TEXT[verdict] });
        return;
      }
      ringOnce(
        { kind: "ring", callId: r.callId, roomId: r.roomId, callerId: r.callerId, callerName: r.callerName, callerImageUrl: r.callerImageUrl, callType: "audio", sentAt: r.sentAt },
        r.answer ? "answer" : r.decline ? "decline" : null,
      );
    };
    const q = new URLSearchParams(window.location.search);
    const fromNote = openedRingFrom(q);
    if (fromNote) {
      // Once: a reload must not ring it again.
      for (const k of ["incoming", "room", "from", "name", "img", "at", "answer", "decline", "to"]) q.delete(k);
      window.history.replaceState(null, "", window.location.pathname + (q.size ? `?${q}` : ""));
      void openFromNotification(fromNote);
    }

    // The notification's Answer or Decline while this tab already rings for that call.
    const onAnswer = (e: MessageEvent) => {
      const m = e.data as { source?: string; answer?: string; decline?: string; open?: string | null } | null;
      const c = current.current;
      if (m?.source !== "operator-calls") return;
      if (!(c instanceof IncomingCall) || c.view().state.phase !== "ringing") {
        // Not ringing for it here (this page was reloaded or asleep when the ring came): answer from the link.
        if (m.answer && m.open && opened.current !== m.answer && !current.current) {
          try {
            const link = openedRingFrom(new URL(m.open, window.location.origin).searchParams);
            if (link && link.callId === m.answer) void openFromNotification(link);
          } catch {
            // a link that does not parse: nothing to answer from
          }
        }
        return;
      }
      if (m.answer && c.callId === m.answer) {
        log?.(`incoming ${m.answer.slice(0, 8)}: answered from the notification`);
        void acceptWithToasts(c);
      } else if (m.decline && c.callId === m.decline) {
        log?.(`incoming ${m.decline.slice(0, 8)}: declined from the notification`);
        void c.decline();
      }
    };
    navigator.serviceWorker?.addEventListener("message", onAnswer);
    const off = onCallPushMessage(onPush);
    return () => {
      off();
      navigator.serviceWorker?.removeEventListener("message", onAnswer);
    };
  }, [enabled, onView]);

  // The ring lock goes when the call is over; the title says who is calling while it rings.
  useEffect(() => {
    if (!view) return;
    if (view.state.phase === "ended") {
      ended.current.get(view.callId)?.();
      ended.current.delete(view.callId);
    }
    if (view.state.phase !== "ringing") return;
    const before = document.title;
    let on = false;
    const t = setInterval(() => {
      on = !on;
      document.title = on ? `${view.peer.name} is calling` : before;
    }, 1000);
    // The browser keeps the ringtone silent on a page nobody has clicked yet: say so with a
    // system notification (it makes the system's sound). A tab in the background already has
    // the service worker's. Closed when the ring stops.
    const tag = `operator-call-${view.callId}`;
    const check = setTimeout(() => {
      // Not for a call the user just opened from a notification.
      if (opened.current === view.callId) return;
      if (!ringtone.current?.blocked?.() || document.visibilityState !== "visible") return;
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      if (CALL_LOG) console.info(`[OpCall] incoming ${view.callId.slice(0, 8)}: ringtone held back until the page is clicked: notification shown`);
      void navigator.serviceWorker?.ready
        .then((reg) =>
          reg.showNotification(`${view.peer.name} is calling`, {
            body: "Operator call. Answer in the open tab.",
            tag,
            requireInteraction: true,
            icon: view.peer.imageUrl || undefined,
            data: { notificationId: view.callId, roomId: view.roomId },
          }),
        )
        .catch(() => {});
    }, 800);
    return () => {
      clearInterval(t);
      clearTimeout(check);
      document.title = before;
      void navigator.serviceWorker?.ready
        .then((reg) => reg.getNotifications({ tag }))
        .then((shown) => shown.forEach((n) => n.close()))
        .catch(() => {});
    };
  }, [view?.callId, view?.state.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const answer = useCallback(async () => {
    const c = current.current;
    if (c instanceof IncomingCall) await acceptWithToasts(c);
  }, []);

  // The call's sound must play while it is connected (audio-keeper.ts): a few tries, then a
  // warning in the bar with Try again, rather than a silent call.
  const keeper = useRef<AudioKeeper | null>(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const phase = view?.state.phase;
  const callId = view?.callId;
  useEffect(() => {
    const el = audio.current;
    if (!el) return;
    if (phase === "connected" || phase === "reconnecting") {
      if (!keeper.current) {
        const log = CALL_LOG ? (s: string) => console.info(`[OpCall] ${callId?.slice(0, 8)} ${s}`) : undefined;
        const probe = async () => (await current.current?.inboundAudio())?.samples ?? null;
        keeper.current = new AudioKeeper(el, { probe, log, onBlocked: () => setAudioBlocked(true), onRecovered: () => setAudioBlocked(false) });
      }
      keeper.current.start();
    } else if (keeper.current) {
      keeper.current.stop();
      keeper.current = null;
      setAudioBlocked(false);
    }
  }, [phase, callId]);
  useEffect(() => () => keeper.current?.stop(), []);

  const ctx = useMemo<CallsContext>(() => ({ enabled, inCall: !!view, call }), [enabled, view, call]);
  const live = view && view.state.phase !== "ended" && view.state.phase !== "ending" && view.state.phase !== "ringing";
  const ringing = view?.state.phase === "ringing";

  return (
    <Ctx.Provider value={ctx}>
      {children}
      <audio ref={audio} autoPlay playsInline className="hidden" />
      {/* Room under the page's last lines, so the docked bar does not cover them. */}
      {(view || notice) && <div aria-hidden className="h-28" />}
      {!view && notice && (
        <div data-call-notice role="status" aria-live="polite" className="fixed inset-x-0 bottom-0 z-50 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pl-72">
          <div className="mx-auto flex max-w-3xl items-center gap-4 rounded-2xl border border-border/60 bg-card p-4 shadow-lg">
            {notice.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={notice.imageUrl} alt="" className="w-10 h-10 rounded-full object-cover shrink-0" />
            ) : (
              <div className="w-10 h-10 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-sm shrink-0">
                {notice.name[0]}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-foreground truncate">{notice.name}</p>
              <p className="text-xs text-muted-foreground" data-call-notice-text>
                {notice.text}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
              OK
            </Button>
          </div>
        </div>
      )}
      {view && (
        <div
          data-call-bar
          data-call-phase={view.state.phase}
          data-call-status={view.status}
          data-call-direction={view.outgoing ? "outgoing" : "incoming"}
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-0 z-50 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pl-72"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-4 rounded-2xl border border-border/60 bg-card p-4 shadow-lg">
            {view.peer.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={view.peer.imageUrl} alt="" className="w-10 h-10 rounded-full object-cover shrink-0" />
            ) : (
              <div className="w-10 h-10 rounded-full gradient-gold flex items-center justify-center text-primary-foreground font-heading font-bold text-sm shrink-0">
                {view.peer.name[0]}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="font-semibold text-sm text-foreground truncate" data-call-name>
                {view.peer.name}
              </p>
              <p className="text-xs text-muted-foreground" data-call-status-text>
                {view.status}
                {view.state.phase === "connected" && view.connectedAt ? ` · ${clock(now - view.connectedAt)}` : ""}
              </p>
              {live && audioBlocked && (
                <p className="text-xs text-destructive" role="alert" data-call-audio-warning>
                  {"Can't play this call's sound. Other tabs or apps may be using audio: close some, then "}
                  <button type="button" className="underline font-medium" data-call-audio-retry onClick={() => keeper.current?.retry()}>
                    try again
                  </button>
                  .
                </p>
              )}
            </div>
            {ringing && (
              <>
                <Button variant="destructive" size="icon" aria-label="Decline" data-call-decline className="h-11 w-11 md:h-9 md:w-9" onClick={() => void (current.current as IncomingCall | null)?.decline()}>
                  <PhoneOff className="w-4 h-4" />
                </Button>
                <Button size="icon" aria-label="Answer" data-call-answer className="h-11 w-11 md:h-9 md:w-9 bg-green-600 text-white hover:bg-green-700" onClick={() => void answer()}>
                  <Phone className="w-4 h-4" />
                </Button>
              </>
            )}
            {live && (
              <>
                <Button
                  variant="outline"
                  size="icon"
                  aria-pressed={view.muted}
                  aria-label={view.muted ? "Unmute" : "Mute"}
                  data-call-mute
                  className="h-11 w-11 md:h-9 md:w-9"
                  onClick={() => current.current?.setMuted(!view.muted)}
                >
                  {view.muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                </Button>
                <Button
                  variant="destructive"
                  size="icon"
                  aria-label="End call"
                  data-call-end
                  className="h-11 w-11 md:h-9 md:w-9"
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
