import { describe, expect, it } from "vitest";
import { planEndOnClose, staleBecauseRoomGone, validIds } from "@/lib/calls/end-on-close";

const base = { uid: "u1", roomId: "r1", callId: "c1" };
describe("planEndOnClose", () => {
  it("my own call: clears my busy flag and deletes the room", () => {
    expect(planEndOnClose({ ...base, user: { currentCallId: "r1" }, room: { participants: ["u1", "u2"] } })).toEqual({ clearBusy: true, deleteRoom: true });
  });
  it("matches the call id as well as the room id", () => {
    expect(planEndOnClose({ ...base, user: { currentCallId: "c1" }, room: { participants: ["u1"] } }).clearBusy).toBe(true);
  });
  it("someone else's room is never deleted, and another call's flag is kept", () => {
    expect(planEndOnClose({ ...base, user: { currentCallId: "other" }, room: { participants: ["u2", "u3"] } })).toEqual({ clearBusy: false, deleteRoom: false });
  });
  it("the room has no participant list: my own busy flag naming it is enough to delete it", () => {
    expect(planEndOnClose({ ...base, user: { currentCallId: "r1" }, room: { offer: {} } })).toEqual({ clearBusy: true, deleteRoom: true });
  });
  it("room already gone: only the flag", () => {
    expect(planEndOnClose({ ...base, user: { currentCallId: "r1" }, room: null })).toEqual({ clearBusy: true, deleteRoom: false });
  });
  it("no user record or malformed participants do nothing", () => {
    expect(planEndOnClose({ ...base, user: null, room: { participants: "u1" } })).toEqual({ clearBusy: false, deleteRoom: false });
  });
});
describe("validIds", () => {
  it("accepts ids and rejects paths and odd characters", () => {
    expect(validIds("e2e-tab-1a2b", "6f1c-aa")).toBe(true);
    expect(validIds("../x", "c")).toBe(false);
    expect(validIds("a/b", "c")).toBe(false);
    expect(validIds("", "c")).toBe(false);
    expect(validIds(5, "c")).toBe(false);
  });
});
describe("staleBecauseRoomGone", () => {
  const d = { inCall: true, currentCallId: "r1" };
  it("room gone and past the grace: stale", () => expect(staleBecauseRoomGone(d, false, 1000, 1000 + 31_000)).toBe(true));
  it("room gone but the call just started: not stale", () => expect(staleBecauseRoomGone(d, false, 1000, 1000 + 5_000)).toBe(false));
  it("room present: not stale", () => expect(staleBecauseRoomGone(d, true, 1000, 1000 + 99_000)).toBe(false));
  it("no call id or no start time: not stale", () => {
    expect(staleBecauseRoomGone({ inCall: true }, false, 1000, 99_000)).toBe(false);
    expect(staleBecauseRoomGone(d, false, null, 99_000)).toBe(false);
  });
});
