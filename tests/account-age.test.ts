import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AGE_RANGES, checkAge } from "@/lib/account-age";

// Adults only: a new account's age range and 18+ declaration, stored server side.

const { set, doc, collection, verifyIdToken } = vi.hoisted(() => {
  const set = vi.fn();
  const doc = vi.fn(() => ({ set }));
  const collection = vi.fn(() => ({ doc }));
  const verifyIdToken = vi.fn();
  return { set, doc, collection, verifyIdToken };
});
vi.mock("@/lib/firebase-admin", () => ({
  getAdminServices: () => ({ db: { collection }, adminAuth: { verifyIdToken } }),
}));

function post(body: unknown, token: string | null = "tok") {
  return new NextRequest("http://localhost/api/account/age", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

let POST: (req: NextRequest) => Promise<Response>;
beforeAll(async () => {
  ({ POST } = await import("@/app/api/account/age/route"));
}, 60_000);

beforeEach(() => {
  set.mockReset().mockResolvedValue(undefined);
  doc.mockClear();
  collection.mockClear();
  verifyIdToken.mockReset().mockResolvedValue({ uid: "web1" });
});

describe("checkAge", () => {
  it("the same six ranges as the app, youngest first", () => {
    expect(AGE_RANGES).toEqual(["18-24", "25-34", "35-44", "45-54", "55-64", "65+"]);
  });
  it("needs the declaration and a known range", () => {
    expect(checkAge({ ageRange: "25-34" })).toMatchObject({ ok: false, code: "not_adult" });
    expect(checkAge({ ageRange: "25-34", adult: "yes" })).toMatchObject({ ok: false, code: "not_adult" });
    expect(checkAge({ ageRange: "17", adult: true })).toMatchObject({ ok: false, code: "bad_age" });
    expect(checkAge(null)).toMatchObject({ ok: false });
    expect(checkAge({ ageRange: "65+", adult: true })).toEqual({ ok: true, ageRange: "65+" });
  });
});

describe("POST /api/account/age", () => {
  it("stores the range and the time of the declaration in matching_state, for the signed-in user", async () => {
    const res = await POST(post({ ageRange: "35-44", adult: true }));
    expect(res.status).toBe(200);
    expect(collection).toHaveBeenCalledWith("matching_state");
    expect(doc).toHaveBeenCalledWith("web1");
    const [fields, opts] = set.mock.calls[0];
    expect(fields).toMatchObject({ ageRange: "35-44" });
    expect(typeof fields.adultConfirmedAtMs).toBe("number");
    expect(opts).toEqual({ merge: true });
    expect(collection).not.toHaveBeenCalledWith("user");
  });
  it("refuses without the declaration or with an unknown range; nothing stored", async () => {
    const a = await POST(post({ ageRange: "35-44" }));
    expect(a.status).toBe(400);
    expect((await a.json()).code).toBe("not_adult");
    const b = await POST(post({ ageRange: "12-17", adult: true }));
    expect((await b.json()).code).toBe("bad_age");
    expect(set).not.toHaveBeenCalled();
  });
  it("refuses without a valid sign-in", async () => {
    expect((await POST(post({ ageRange: "35-44", adult: true }, null))).status).toBe(401);
    verifyIdToken.mockRejectedValue(new Error("bad"));
    expect((await POST(post({ ageRange: "35-44", adult: true }))).status).toBe(401);
    expect(set).not.toHaveBeenCalled();
  });
});
