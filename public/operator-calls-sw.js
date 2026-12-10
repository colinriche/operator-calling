/* Operator calls in the browser (operator repo: docs/WEB_CALLING_PLAN.md).
 *
 * Receives the call pushes the backend sends this browser (data only: the FCM direct-call
 * data, see lib/calls/push.ts). Every push goes to the open tabs; the tab in front rings.
 * With no tab in front, a ring is shown as a notification that opens the site, and the end
 * of the call (or another device answering) closes it. No third-party code is loaded here.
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

async function handle(data) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const w of windows) w.postMessage({ source: "operator-calls", data });

  if (!data.callAction || !(data.notificationId || data.webrtcRoomId)) return;
  const tag = "operator-call-" + (data.notificationId || data.webrtcRoomId);

  if (data.callAction === "end") {
    const shown = await self.registration.getNotifications({ tag });
    for (const n of shown) n.close();
    return;
  }

  const sentAt = Number(data.timestamp) || 0;
  if (sentAt && Math.abs(Date.now() - sentAt) > RING_FRESH_MS) return; // a late ring: nothing to answer
  if (windows.some((w) => w.visibilityState === "visible")) return; // the open tab rings

  const name = data.name || data.username || "Someone";
  await self.registration.showNotification(name + " is calling", {
    body: "Operator call. Open to answer.",
    tag,
    renotify: true,
    requireInteraction: true,
    icon: data.imageUrl || undefined,
    data: { notificationId: data.notificationId || "", roomId: data.webrtcRoomId || "" },
  });
}

self.addEventListener("push", (event) => {
  event.waitUntil(handle(callData(event)));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const d = event.notification.data || {};
  const url = "/dashboard/calls?incoming=" + encodeURIComponent(d.notificationId || d.roomId || "");
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // A dashboard tab is open: it is the one ringing (the call bar). Bring it to the front;
    // navigating would drop the ring.
    const ringing = windows.find((w) => {
      const u = new URL(w.url);
      return u.origin === self.location.origin && u.pathname.startsWith("/dashboard") && "focus" in w;
    });
    if (ringing) {
      await ringing.focus();
      return;
    }
    for (const w of windows) {
      if (new URL(w.url).origin === self.location.origin && "focus" in w) {
        await w.focus();
        if ("navigate" in w) await w.navigate(url);
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
