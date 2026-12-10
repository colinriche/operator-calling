// Adults only (2026-12-10): a new account gives an age range and declares it is 18 or over
// before its profile is made, on the website as in the app. Kept server side in
// matching_state/{uid} (read by the owner only, written by servers), never on the user document,
// which every signed-in user can read. Same fields and ranges as the app's functions
// (functions/matching.js AGE_RANGES, matching_runtime.setAge).

/** Youngest first; stored as is. */
export const AGE_RANGES = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
export type AgeRange = (typeof AGE_RANGES)[number];


export type AgeCheck =
  | { ok: true; ageRange: AgeRange }
  | { ok: false; code: "not_adult" | "bad_age"; message: string };

/** What a request may store: the declaration must be true and the range one of AGE_RANGES. */
export function checkAge(body: unknown): AgeCheck {
  const b = (body ?? {}) as { adult?: unknown; ageRange?: unknown };
  if (b.adult !== true) {
    return { ok: false, code: "not_adult", message: "The Operator is for adults (18 or over) only." };
  }
  if (typeof b.ageRange !== "string" || !(AGE_RANGES as readonly string[]).includes(b.ageRange)) {
    return { ok: false, code: "bad_age", message: "Choose your age range." };
  }
  return { ok: true, ageRange: b.ageRange as AgeRange };
}
