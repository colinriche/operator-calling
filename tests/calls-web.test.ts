import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeCallPush, openedRingFrom, openedRingQuery, openedVerdict, REQUIRED_KEYS, RING_MS, ringIsStale } from "@/lib/calls/push";
import { callsAccountFrom, rememberedAccountFrom } from "@/lib/calls/session";
import { browserLabel, microphoneHelp, phoneKind, supportFrom } from "@/lib/calls/web-push";

// Browser call pushes are pinned by the operator repo's contract fixtures (*.web.json),
// copied here. When the operator repo is checked out next to this one, the copies must match.
const FIXTURES = path.join(__dirname, "fixtures/calls");
const SOURCE = path.join(__dirname, "../../operator/contract/fixtures");
const names = fs.readdirSync(FIXTURES).filter((f) => f.endsWith(".web.json"));
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
const data = (name: string, sentAt = 1_800_000_000_000) => ({ ...fixture(name).message.data, timestamp: String(sentAt) });

describe("browser call pushes (contract fixtures)", () => {
  it("has the fixtures", () => {
    expect(names.sort()).toEqual([
      "direct_call_answered_elsewhere.web.json",
      "direct_call_declined_elsewhere.web.json",
      "direct_call_end.web.json",
      "direct_call_ring.web.json",
    ]);
  });

  it.skipIf(!fs.existsSync(SOURCE))("matches the operator repo's fixtures", () => {
    const upstream = fs.readdirSync(SOURCE).filter((f) => f.endsWith(".web.json")).sort();
    expect(upstream).toEqual(names.sort());
    for (const n of names) expect(fixture(n)).toEqual(JSON.parse(fs.readFileSync(path.join(SOURCE, n), "utf8")));
  });

  it("agrees on the required keys", () => {
    for (const n of names) expect(fixture(n).required).toEqual([...REQUIRED_KEYS]);
  });

  it("a ring decodes to who is calling and which room", () => {
    expect(decodeCallPush(data("direct_call_ring.web.json"))).toEqual({
      kind: "ring",
      callId: "11111111-1111-4111-8111-111111111111",
      roomId: "22222222-2222-4222-8222-222222222222",
      callerId: "caller-uid",
      callerName: "Ada Caller",
      callerUsername: "ada",
      callerImageUrl: "https://example.test/ada.png",
      callType: "audio",
      sentAt: 1_800_000_000_000,
    });
  });

  it("the end, and the end because another device answered", () => {
    expect(decodeCallPush(data("direct_call_end.web.json"))).toMatchObject({ kind: "end", answeredElsewhere: false, declinedElsewhere: false });
    expect(decodeCallPush(data("direct_call_declined_elsewhere.web.json"))).toMatchObject({ kind: "end", answeredElsewhere: false, declinedElsewhere: true });
    expect(decodeCallPush(data("direct_call_answered_elsewhere.web.json"))).toMatchObject({
      kind: "end",
      answeredElsewhere: true,
      callId: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("anything else is not a call", () => {
    const ring = data("direct_call_ring.web.json");
    expect(decodeCallPush({ ...ring, type: "group_call_invite" }).kind).toBe("other");
    expect(decodeCallPush({ ...ring, timestamp: 5 }).kind).toBe("other");
    expect(decodeCallPush({ ...ring, notificationId: "" }).kind).toBe("other");
    expect(decodeCallPush(Object.fromEntries(Object.entries(ring).filter(([k]) => k !== "webrtcRoomId"))).kind).toBe("other");
    expect(decodeCallPush(null).kind).toBe("other");
  });

  it("a ring older than 45 s is stale", () => {
    const now = 1_800_000_000_000;
    expect(ringIsStale({ sentAt: now - 45_000 }, now)).toBe(false);
    expect(ringIsStale({ sentAt: now - 45_001 }, now)).toBe(true);
    expect(ringIsStale({ sentAt: now + 60_000 }, now)).toBe(true);
  });
});

describe("the account calls run as", () => {
  it("the website login itself, or the phone account it resolves to", () => {
    expect(callsAccountFrom(200, { status: "found", uid: "w", canonicalUserId: "w", token: null }, "w")).toEqual({ kind: "same", uid: "w" });
    expect(callsAccountFrom(200, { status: "found", uid: "w", canonicalUserId: "p", token: "ct" }, "w")).toEqual({ kind: "other", uid: "p", token: "ct" });
  });

  it("a remembered calls account counts only for the same website sign-in, without a token", () => {
    const same = JSON.stringify({ webUid: "w", kind: "same", uid: "w" });
    expect(rememberedAccountFrom(same, "w")).toEqual({ webUid: "w", kind: "same", uid: "w" });
    expect(rememberedAccountFrom(same, "someone-else")).toBeNull();
    expect(rememberedAccountFrom(JSON.stringify({ webUid: "w", kind: "same", uid: "x" }), "w")).toBeNull();
    expect(rememberedAccountFrom(JSON.stringify({ webUid: "w", kind: "other", uid: "m" }), "w")).toEqual({ webUid: "w", kind: "other", uid: "m" });
    expect(rememberedAccountFrom(JSON.stringify({ webUid: "w", kind: "error", uid: "m" }), "w")).toBeNull();
    expect(rememberedAccountFrom("not json", "w")).toBeNull();
    expect(rememberedAccountFrom(null, "w")).toBeNull();
  });

  it("refusals", () => {
    expect(callsAccountFrom(200, { status: "not_found", uid: "w" }, "w")).toEqual({ kind: "error", reason: "no_profile" });
    expect(callsAccountFrom(409, { status: "multiple_matches" }, "w")).toEqual({ kind: "error", reason: "multiple_matches" });
    expect(callsAccountFrom(403, { status: "account_deleted" }, "w")).toEqual({ kind: "error", reason: "account_deleted" });
    expect(callsAccountFrom(500, {}, "w")).toEqual({ kind: "error", reason: "unavailable" });
    expect(callsAccountFrom(200, { status: "found", canonicalUserId: "p", token: null }, "w")).toEqual({ kind: "error", reason: "unavailable" });
    expect(callsAccountFrom(200, null, "w")).toEqual({ kind: "error", reason: "unavailable" });
  });
});

describe("browser support", () => {
  const desktop = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const env = { hasServiceWorker: true, hasPush: true, hasNotification: true, permission: "default", userAgent: desktop, standalone: false };

  it("desktop browsers with push are fine; blocked notifications are reported", () => {
    expect(supportFrom(env)).toBe("ok");
    expect(supportFrom({ ...env, permission: "denied" })).toBe("denied");
    expect(supportFrom({ ...env, hasPush: false })).toBe("unsupported");
  });

  it("iPhone Safari needs the Home Screen app", () => {
    expect(supportFrom({ ...env, userAgent: iphone, hasPush: false })).toBe("ios_needs_home_screen");
    expect(supportFrom({ ...env, userAgent: iphone, standalone: true })).toBe("ok");
  });

  it("labels browsers without detail", () => {
    expect(browserLabel(desktop)).toBe("Chrome on macOS");
    expect(browserLabel(iphone)).toBe("Safari on iOS");
    expect(browserLabel("Mozilla/5.0 (Windows NT 10.0) Gecko/20100101 Firefox/140.0")).toBe("Firefox on Windows");
    expect(browserLabel("x")).toBe("Browser");
  });
});

describe("a ring opened from the notification (phase 3)", () => {
  const ring = { callId: "c-1", roomId: "r-1", callerId: "caller-uid", callerName: "Ada Caller", callerImageUrl: "https://example.test/ada.png", sentAt: 1_800_000_000_000, answer: true, decline: false };

  it("the page reads back what the notification passed", () => {
    expect(openedRingFrom(new URLSearchParams(openedRingQuery(ring)))).toEqual(ring);
    expect(openedRingFrom(new URLSearchParams(openedRingQuery({ ...ring, answer: false, callerImageUrl: undefined })))).toEqual({
      ...ring,
      answer: false,
      callerImageUrl: undefined,
    } as never);
  });

  it("the notification's Decline: decline on arrival, never with Answer", () => {
    expect(openedRingFrom(new URLSearchParams(openedRingQuery({ ...ring, answer: false, decline: true })))).toMatchObject({ answer: false, decline: true });
    expect(openedRingFrom(new URLSearchParams(openedRingQuery({ ...ring, answer: true, decline: true })))).toMatchObject({ answer: true, decline: false });
    expect(openedRingFrom(new URLSearchParams("incoming=c&room=r&from=u&answer=1&decline=1"))).toMatchObject({ answer: true, decline: false });
  });

  it("the service worker builds the same query", () => {
    const sw = fs.readFileSync(path.join(__dirname, "../public/operator-calls-sw.js"), "utf8");
    for (const k of [/incoming:/, /room:/, /from:/, /\n\s+name,\n/, /at:/, /"img"/, /"answer"/]) expect(sw).toMatch(k);
    expect(sw).toContain("/dashboard/calls?");
    expect(sw).toContain('{ action: "decline", title: "Decline" }');
    expect(sw).toContain('"&decline=1"');
  });

  it("the notification's look: the caller's photo for a direct call or callback, else the app icon; the badge always", async () => {
    const sw = fs.readFileSync(path.join(__dirname, "../public/operator-calls-sw.js"), "utf8");
    const start = sw.indexOf("const APP_ICON"), end = sw.indexOf("async function handle");
    const look = new Function(`${sw.slice(start, end)}; return notificationLook;`)() as (d: Record<string, string>, at: number) => Record<string, unknown>;
    const photo = "https://example.test/ada.png";
    expect(look({ callAction: "join", imageUrl: photo }, 5)).toMatchObject({ icon: photo, badge: "/icons/notify-badge.png", body: "Incoming call · Operator", timestamp: 5 });
    expect(look({ callAction: "join", imageUrl: photo, ringText: "Calling you back" }, 5)).toMatchObject({ icon: photo, body: "Calling you back · Operator" });
    expect(look({ callAction: "join" }, 5).icon).toBe("/icons/notify-icon.png");
    expect(look({ callAction: "join", imageUrl: "http://plain.test/x.png" }, 5).icon).toBe("/icons/notify-icon.png");
    expect(look({ callAction: "join", groupId: "g", imageUrl: photo }, 5).icon).toBe("/icons/notify-icon.png");
    expect(look({ callAction: "group", imageUrl: photo }, 5).icon).toBe("/icons/notify-icon.png");
    for (const f of ["notify-icon.png", "notify-badge.png"]) expect(fs.existsSync(path.join(__dirname, "../public/icons", f))).toBe(true);
  });

  it("anything else is not an opened ring; only https images", () => {
    expect(openedRingFrom(new URLSearchParams("incoming=c-1"))).toBeNull();
    expect(openedRingFrom(new URLSearchParams("tab=history"))).toBeNull();
    expect(openedRingFrom(new URLSearchParams("incoming=c&room=r&from=u&img=javascript:x"))?.callerImageUrl).toBeUndefined();
  });

  it("rings only while the call still rings; otherwise says why", () => {
    const now = 1_800_000_010_000;
    expect(openedVerdict({ offer: {} }, now - 10_000, now)).toBe("ring");
    expect(openedVerdict(null, now - 10_000, now)).toBe("missed");
    expect(openedVerdict({ offer: {} }, now - RING_MS - 1, now)).toBe("missed");
    expect(openedVerdict({ offer: {}, answeredBy: { device: "phone" } }, now, now)).toBe("answeredElsewhere");
    expect(openedVerdict({ offer: {}, answeredBy: { device: "phone", declined: true } }, now, now)).toBe("declinedElsewhere");
  });
});

describe("mobile web (phase 4)", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 12; SM-G973F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  const TABLET = "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const FIREFOX = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";

  it("knows a phone from a tablet or a computer", () => {
    expect(phoneKind(ANDROID)).toBe("android");
    expect(phoneKind(IPHONE)).toBe("ios");
    expect(phoneKind(TABLET)).toBeNull();
    expect(phoneKind(MAC)).toBeNull();
  });

  it("says where to allow the microphone, per browser", () => {
    expect(microphoneHelp(ANDROID)).toMatch(/Permissions/);
    expect(microphoneHelp(IPHONE)).toMatch(/Settings, then Apps, Safari, Microphone/);
    expect(microphoneHelp(FIREFOX)).toMatch(/address bar/);
    expect(microphoneHelp(MAC)).toMatch(/browser's settings/);
  });

  it("an iPhone outside the Home Screen is told to add it; inside, it can ring", () => {
    const env = { hasServiceWorker: true, hasPush: true, hasNotification: true, permission: "default", userAgent: IPHONE };
    expect(supportFrom({ ...env, standalone: false })).toBe("ios_needs_home_screen");
    expect(supportFrom({ ...env, standalone: true })).toBe("ok");
    expect(supportFrom({ ...env, userAgent: ANDROID, standalone: false })).toBe("ok");
  });
});
