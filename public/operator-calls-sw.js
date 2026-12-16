/* Operator calls in the browser (operator repo: docs/WEB_CALLING_PLAN.md).
 *
 * Receives the call pushes the backend sends this browser (data only: the FCM direct-call
 * data, see lib/calls/push.ts). Every push goes to the open tabs; the tab in front rings.
 * With no tab in front, a ring is shown as a notification that opens the site, and the end
 * of the call (or another device answering) closes it. No third-party code is loaded here.
 *
 * Phase 3: the notification opens /dashboard/calls with the call in its query (built as
 * lib/calls/push.ts openedRingQuery does: keep in step). The page re-checks the call before
 * it rings; the Answer button answers on arrival. Decline: a dashboard tab that rings for the
 * call declines it, left where it is; with none, the page opens and declines on arrival.
 */

const RING_FRESH_MS = 45000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function callData(event) {
  try {
    const payload = event.data ? event.data.json() : {};
    const data = payload && typeof payload === "object" ? payload.data || {} : {};
    return typeof data === "object" && data ? data : {};
  } catch {
    return {};
  }
}

// The last few ends this worker handled, with when (kept in a cache, as a worker forgets its
// variables when it sleeps). For the rig; nothing reads them in the product.
async function logEnd(tag, note) {
  try {
    const c = await caches.open("operator-calls-ends");
    await c.put("/__ends/" + encodeURIComponent(tag), new Response(Date.now() + " " + note));
  } catch {
    // nothing to do
  }
}

// The notification's look (the browser and the system draw it; only these are ours).
// A direct call or a callback shows the caller's photo when there is one, with the Operator
// badge; anything else (and no photo) shows the Operator app icon.
const APP_ICON = "/icons/notify-icon.png";
const BADGE = "/icons/notify-badge.png";
function notificationLook(data, sentAt) {
  // A direct ring ("join"; a callback is one with its own ringText), not a group's.
  const personal = data.callAction === "join" && !data.groupId;
  const photo = personal && /^https:\/\//.test(data.imageUrl || "") ? data.imageUrl : null;
  return {
    body: (data.ringText || "Incoming call") + " · Operator",
    icon: photo || APP_ICON,
    badge: BADGE,
    vibrate: [400, 200, 400, 200, 400],
    timestamp: sentAt || Date.now(),
  };
}

// The page's notes (Cache storage): "/__signedout" present = nobody is signed in for calls here
// (show nothing); "/__account" = the account this browser rings for (see web-push.ts).
async function note(key) {
  try {
    const hit = await (await caches.open("operator-calls-state")).match(key);
    return hit ? await hit.text() : null;
  } catch {
    return null;
  }
}

async function handle(data) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const w of windows) w.postMessage({ source: "operator-calls", data });

  if (!data.callAction || !(data.notificationId || data.webrtcRoomId)) return;
  const tag = "operator-call-" + (data.notificationId || data.webrtcRoomId);

  if (data.callAction === "end") {
    const shown = await self.registration.getNotifications({ tag });
    for (const n of shown) n.close();
    // The page side can read when the end came (the rig times the notification going).
    await logEnd(tag, `${shown.length} closed, ${(await self.registration.getNotifications({ tag })).length} left`);
    return;
  }

  const sentAt = Number(data.timestamp) || 0;
  if (sentAt && Math.abs(Date.now() - sentAt) > RING_FRESH_MS) return; // a late ring: nothing to answer
  if ((await note("/__signedout")) !== null) return; // signed out here: nobody to ring
  if (windows.some((w) => w.visibilityState === "visible")) return; // the open tab rings

  const name = data.name || data.username || "Someone";
  const q = new URLSearchParams({
    incoming: data.notificationId || data.webrtcRoomId,
    room: data.webrtcRoomId || "",
    from: data.userId || "",
    name,
    at: String(sentAt || Date.now()),
  });
  const to = await note("/__account");
  if (to) q.set("to", to); // the account this browser rings for: a page opened by another account says so
  if (data.imageUrl) q.set("img", data.imageUrl);
  const url = "/dashboard/calls?" + q.toString();
  const declineUrl = url + "&decline=1";
  q.set("answer", "1");
  await self.registration.showNotification(name, {
    ...notificationLook(data, sentAt),
    tag,
    renotify: true,
    requireInteraction: true,
    // Chrome on Android gives every action button of one notification the same Android PendingIntent
    // record, so a tap on Answer fires whichever action was set last (Decline). One button there, and
    // the notification itself still opens the ring for a Decline.
    actions: /Android/i.test(self.navigator.userAgent)
      ? [{ action: "answer", title: "Answer" }]
      : [
          { action: "answer", title: "Answer" },
          { action: "decline", title: "Decline" },
        ],
    data: { notificationId: data.notificationId || "", roomId: data.webrtcRoomId || "", url, answerUrl: "/dashboard/calls?" + q.toString(), declineUrl, shownAt: Date.now() },
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(handle(callData(event)));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const url = (event.action === "answer" ? d.answerUrl : event.action === "decline" ? d.declineUrl : d.url) || "/dashboard/calls";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // A dashboard tab is open: it is the one ringing (the call bar). Bring it to the front;
    // navigating would drop the ring.
    const ringing = windows.find((w) => {
      const u = new URL(w.url);
      return u.origin === self.location.origin && u.pathname.startsWith("/dashboard") && "focus" in w;
    });
    if (ringing && event.action === "decline") {
      // That tab declines the call it rings for; it stays where it is.
      ringing.postMessage({ source: "operator-calls", decline: d.notificationId || d.roomId });
      return;
    }
    if (ringing) {
      await ringing.focus();
      // Answer: that tab answers the call it rings for.
      // `open` lets a page that is not holding the ring (reloaded or frozen in the background)
      // answer from the link instead of dropping the message.
      if (event.action === "answer") ringing.postMessage({ source: "operator-calls", answer: d.notificationId || d.roomId, open: d.answerUrl || null });
      return;
    }
    for (const w of windows) {
      if (new URL(w.url).origin === self.location.origin && "focus" in w) {
        await w.focus();
        if ("navigate" in w) await w.navigate(url);
        return;
      }
    }
    // The page the worker opened is not always put in front (the installed app on Android 15 stays
    // behind the launcher when a notification button opens it), so ask for the front explicitly.
    const opened = await self.clients.openWindow(url);
    if (opened && "focus" in opened && !opened.focused) await opened.focus().catch(() => {});
  })());
});
