import { describe, it, expect } from "vitest";
import { canChangeMember, canManageGroup, membersOf, pickManagedGroup, roleOf } from "../lib/group-admin";

// An app-made group: createdBy + memberIds + members map, no memberships records.
const appGroup = {
  createdBy: "alice",
  memberIds: ["alice", "bob", "cara"],
  members: {
    alice: { name: "Alice", joinedAt: 1 },
    bob: { name: "Bob", joinedAt: 2 },
    cara: { name: "Cara", joinedAt: 3 },
  },
  roles: { bob: "moderator" },
};

describe("roles from the group document", () => {
  it("the creator is admin; others from the roles map; default member", () => {
    expect(roleOf("alice", appGroup)).toBe("admin");
    expect(roleOf("bob", appGroup)).toBe("moderator");
    expect(roleOf("cara", appGroup)).toBe("member");
  });

  it("an older website group's memberships record adds a role", () => {
    const g = { memberIds: ["dan"], members: {} };
    expect(roleOf("dan", g, { groupId: "g", userId: "dan", role: "admin" })).toBe("admin");
  });

  it("a roles-map role wins over a memberships record", () => {
    expect(roleOf("bob", appGroup, { groupId: "g", userId: "bob", role: "admin" })).toBe("moderator");
  });

  it("ignores roles it does not know", () => {
    expect(roleOf("cara", { ...appGroup, roles: { cara: "owner" } })).toBe("member");
  });

  it("a role written into the members map grants nothing (only managers write roles)", () => {
    expect(roleOf("cara", { ...appGroup, members: { cara: { name: "Cara", role: "admin" } } })).toBe("member");
  });
});

describe("who manages a group", () => {
  it("creators and moderators do; members do not", () => {
    expect(canManageGroup("alice", appGroup)).toBe(true);
    expect(canManageGroup("bob", appGroup)).toBe(true);
    expect(canManageGroup("cara", appGroup)).toBe(false);
  });

  it("not someone outside memberIds, nor a banned membership", () => {
    expect(canManageGroup("zed", { ...appGroup, roles: { zed: "admin" } })).toBe(false);
    expect(canManageGroup("bob", appGroup, { groupId: "g", userId: "bob", status: "banned" })).toBe(false);
  });

  it("picks a group the person created before one they moderate", () => {
    const groups = [
      { id: "mod", data: { createdBy: "x", memberIds: ["x", "me"], members: {}, roles: { me: "moderator" } } },
      { id: "mine", data: { createdBy: "me", memberIds: ["me"], members: {} } },
      { id: "plain", data: { createdBy: "y", memberIds: ["y", "me"], members: {} } },
    ];
    expect(pickManagedGroup("me", groups)).toEqual({ groupId: "mine", role: "admin" });
    expect(pickManagedGroup("me", groups.filter((g) => g.id !== "mine"))).toEqual({ groupId: "mod", role: "moderator" });
    expect(pickManagedGroup("me", [groups[2]])).toBeNull();
  });
});

describe("members and what a manager may change", () => {
  it("lists everyone in memberIds with names from the members map", () => {
    const m = membersOf({ ...appGroup, memberIds: ["alice", "bob", "cara", "dan", "bob"] });
    expect(m.map((x) => [x.uid, x.name, x.role, x.isCreator])).toEqual([
      ["alice", "Alice", "admin", true],
      ["bob", "Bob", "moderator", false],
      ["cara", "Cara", "member", false],
      ["dan", "", "member", false],
    ]);
  });

  it("nobody changes the creator or themselves; moderators only change members", () => {
    const [alice, bob, cara] = membersOf(appGroup);
    expect(canChangeMember("admin", "alice", alice)).toBe(false);
    expect(canChangeMember("admin", "alice", bob)).toBe(true);
    expect(canChangeMember("moderator", "bob", bob)).toBe(false);
    expect(canChangeMember("moderator", "bob", cara)).toBe(true);
    expect(canChangeMember("moderator", "bob", { ...cara, role: "admin" })).toBe(false);
    expect(canChangeMember("member", "cara", bob)).toBe(false);
  });
});
