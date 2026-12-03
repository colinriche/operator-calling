import { describe, it, expect } from "vitest";
import {
  callsFromCallbacks,
  callsFromHistory,
  callsFromScheduledGroupCalls,
  groupsFrom,
  notificationsFrom,
  statsFrom,
} from "../lib/dashboard-data";

const t = (iso: string) => new Date(iso);

describe("calls from the app's callHistory", () => {
  it("merges both sides' rows of one call and names the other person", () => {
    const rows = [
      { id: "a", data: { callId: "c1", callerId: "me", calleeId: "bo", callerName: "Me", calleeName: "Bo", startedAt: t("2026-12-01T10:00:00Z"), duration: 125, status: "completed" } },
      { id: "b", data: { callId: "c1", callerId: "me", calleeId: "bo", callerName: "Me", calleeName: "Bo", startedAt: t("2026-12-01T10:00:00Z"), duration: 124, status: "completed" } },
    ];
    const v = callsFromHistory("me", rows);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ name: "Bo", type: "Call", status: "completed", durationLabel: "2 min" });
    expect(v[0].durationMinutes).toBeCloseTo(125 / 60);
  });

  it("a group call the app logged (no peer) is a Group call", () => {
    const v = callsFromHistory("me", [{ id: "g", data: { callId: "g1", participants: ["me", ""], callerId: "", callerName: "Group Call", calleeName: "Me", status: "completed", duration: 90 } }]);
    expect(v[0]).toMatchObject({ name: "Group call", type: "Group", status: "completed" });
  });

  it("unanswered: missed when they called, cancelled when I called", () => {
    const incoming = callsFromHistory("me", [{ id: "x", data: { callId: "c2", callerId: "bo", callerName: "Bo", calleeName: "Me", status: "missed", duration: 0 } }]);
    const outgoing = callsFromHistory("me", [{ id: "y", data: { callId: "c3", callerId: "me", callerName: "Me", calleeName: "Bo", status: "cancelled", duration: 0 } }]);
    expect(incoming[0]).toMatchObject({ name: "Bo", status: "missed", durationLabel: null });
    expect(outgoing[0]).toMatchObject({ name: "Bo", status: "cancelled" });
  });

  it("connected if either side's row says so", () => {
    const v = callsFromHistory("me", [
      { id: "a", data: { callId: "c4", callerId: "bo", callerName: "Bo", status: "missed", duration: 0 } },
      { id: "b", data: { callId: "c4", callerId: "bo", callerName: "Bo", status: "completed", duration: 30 } },
    ]);
    expect(v[0]).toMatchObject({ status: "completed", durationLabel: "30 sec" });
  });
});

describe("scheduled group calls and callbacks", () => {
  const now = t("2026-12-02T12:00:00Z");
  it("group calls: future scheduled is upcoming, past unfired is missed, ended keeps its status", () => {
    const v = callsFromScheduledGroupCalls([
      { id: "1", data: { scheduledAt: t("2026-12-03T09:00:00Z"), status: "scheduled", label: "Family" } },
      { id: "2", data: { scheduledAt: t("2026-12-01T09:00:00Z"), status: "scheduled", creatorName: "Ann" } },
      { id: "3", data: { scheduledAt: t("2026-12-01T09:00:00Z"), status: "completed" } },
    ], now);
    expect(v.map((c) => [c.name, c.status])).toEqual([["Family", "upcoming"], ["Group call by Ann", "missed"], ["Group call", "completed"]]);
    expect(v.every((c) => c.durationMinutes === null)).toBe(true);
  });

  it("callbacks: pending stays pending", () => {
    const v = callsFromCallbacks([{ id: "k", data: { callerName: "Dee", status: "pending", createdAt: now } }]);
    expect(v[0]).toMatchObject({ name: "Dee", type: "Callback request", status: "pending" });
  });
});

describe("notifications, groups and stats", () => {
  it("lists contact requests, group invites and pending callback asks, newest first", () => {
    const n = notificationsFrom(
      [{ id: "r", data: { senderName: "Bo", createdAt: t("2026-12-02T10:00:00Z") } }],
      [{ id: "i", data: { groupName: "Family", createdAt: t("2026-12-02T11:00:00Z") } }],
      [
        { id: "c", data: { callerName: "Dee", status: "pending", createdAt: t("2026-12-02T09:00:00Z") } },
        { id: "d", data: { callerName: "Old", status: "done", createdAt: t("2026-12-02T08:00:00Z") } },
      ],
      t("2026-12-02T12:00:00Z").getTime()
    );
    expect(n.map((x) => x.text)).toEqual([
      "You're invited to Family",
      "Bo wants to add you as a contact",
      "Dee asked you to call them back",
    ]);
  });

  it("groups from memberIds, with the role from the group document", () => {
    const g = groupsFrom("me", [
      { id: "g1", data: { name: "Family", createdBy: "me", memberIds: ["me", "bo"] } },
      { id: "g2", data: { name: "Book club", createdBy: "x", memberIds: ["x", "me"], roles: { me: "moderator" } } },
    ]);
    expect(g.map((x) => [x.name, x.role, x.members])).toEqual([["Book club", "Moderator", 2], ["Family", "Admin", 2]]);
  });

  it("stats count connected calls this week and time talked", () => {
    const now = t("2026-12-02T12:00:00Z"); // a Wednesday
    const calls = callsFromHistory("me", [
      { id: "a", data: { callId: "1", callerId: "me", calleeName: "Bo", startedAt: t("2026-12-01T10:00:00Z"), duration: 3600, status: "completed" } },
      { id: "b", data: { callId: "2", callerId: "bo", callerName: "Bo", startedAt: t("2026-12-01T11:00:00Z"), duration: 0, status: "missed" } },
      { id: "c", data: { callId: "3", callerId: "me", calleeName: "Cy", startedAt: t("2026-11-20T10:00:00Z"), duration: 1800, status: "completed" } },
    ]);
    const s = statsFrom(calls, [], now);
    expect(s.callsThisWeek).toBe(1);
    expect(s.hoursTalking).toBeCloseTo(1.5);
  });
});
