import { describe, expect, it } from "vitest";
import { groupFromRequest, sortGroupRequests, toGroupRequestView } from "@/lib/group-requests";

const ts = (iso: string) => ({ toDate: () => new Date(iso) });

describe("group requests", () => {
  it("reads a request, defaulting what is missing", () => {
    const v = toGroupRequestView("r1", { groupName: "Book Circle", requesterEmail: "a@b.co", createdAt: ts("2026-12-01T10:00:00Z") });
    expect(v).toMatchObject({ id: "r1", groupName: "Book Circle", status: "pending", location: "global", requesterUid: null, memberEmails: [] });
    expect(v.createdAt).toBe("2026-12-01T10:00:00.000Z");
  });

  it("lists pending first (oldest first), then reviewed newest first", () => {
    const at = (id: string, status: string, iso: string) => toGroupRequestView(id, { status, createdAt: ts(iso) });
    const out = sortGroupRequests([
      at("old-done", "approved", "2026-11-01T00:00:00Z"),
      at("new-pending", "pending", "2026-12-02T00:00:00Z"),
      at("new-done", "denied", "2026-12-01T00:00:00Z"),
      at("old-pending", "pending", "2026-11-20T00:00:00Z"),
    ]).map((r) => r.id);
    expect(out).toEqual(["old-pending", "new-pending", "new-done", "old-done"]);
  });

  it("an approved request makes a public group the requester runs", () => {
    const r = toGroupRequestView("r1", { groupName: " Book Circle ", description: "Reading", location: "Leeds, UK" });
    const g = groupFromRequest(r, { uid: "u1", name: "Ann", username: "ann" });
    expect(g).toMatchObject({
      name: "Book Circle", isPrivate: false, requiresApproval: false, type: "general", city: "Leeds, UK",
      createdBy: "u1", memberIds: ["u1"], roles: { u1: "admin" }, groupRequestId: "r1",
    });
    expect(groupFromRequest({ ...r, location: "global" }, { uid: "u1", name: "Ann", username: "" })).not.toHaveProperty("city");
  });
});
