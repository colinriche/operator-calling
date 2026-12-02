/**
 * A group's interests: the same words people pick for themselves (the shared
 * `interests` collection the app's profile and the public browser use), so the
 * browser's "Filter by interest" and search find groups by them.
 */

export const GROUP_INTERESTS_MAX = 10;
export const INTEREST_MAX_LENGTH = 30;
const INTEREST_RE = /^[A-Za-z ]+$/;

export function sanitizeInterest(raw: string): string {
  return raw.replace(/[^A-Za-z ]/g, "").replace(/\s+/g, " ").slice(0, INTEREST_MAX_LENGTH).trim();
}

export function isValidInterest(s: string): boolean {
  return s.length >= 2 && s.length <= INTEREST_MAX_LENGTH && INTEREST_RE.test(s);
}

/** What a request may store: valid words, no repeats (any case), at most 10. */
export function normalizeInterests(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== "string") continue;
    const s = sanitizeInterest(v);
    if (!isValidInterest(s) || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length === GROUP_INTERESTS_MAX) break;
  }
  return out;
}
