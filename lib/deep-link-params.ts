import type { InviteType } from "@/lib/qrinvite";

const VALID_INVITE_TYPES: InviteType[] = [
  "personal",
  "family",
  "work",
  "sport",
  "social",
  "event",
  "group",
  "other",
];

const USERNAME_REGEX = /^[a-z0-9_.-]{2,32}$/i;
const ID_REGEX = /^[a-zA-Z0-9_-]{2,128}$/;

export function sanitizeInviteType(value: string | undefined): InviteType {
  if (!value) return "personal";
  const candidate = value.trim();
  return VALID_INVITE_TYPES.includes(candidate as InviteType) ? (candidate as InviteType) : "personal";
}

export function sanitizeToken(value: string | undefined): string | null {
  if (!value) return null;
  const token = value.trim();
  if (token.length < 8 || token.length > 2048) return null;
  return token;
}

export function sanitizeInviteRef(value: string | undefined): string {
  if (!value) return "";
  const ref = value.trim();
  return USERNAME_REGEX.test(ref) ? ref : "";
}

export function sanitizeGroupId(value: string | undefined): string {
  if (!value) return "";
  const gid = value.trim();
  return ID_REGEX.test(gid) ? gid : "";
}

export function sanitizeMethod(value: string | undefined): "email" | "phone" {
  return value === "phone" ? "phone" : "email";
}

/**
 * A `next` that can only be a page on this site. Browsers read `/\host` as
 * `//host` and drop tabs and newlines from URLs, so a plain "starts with one
 * slash" check let `/\evil.example` through: after a real sign-in the user
 * was sent to another site. The path is resolved against a placeholder origin
 * and kept only if it stays there.
 */
export function sanitizeNextPath(value: string | undefined, fallback = "/dashboard"): string {
  if (!value) return fallback;
  const next = value.trim();
  if (!next.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  const base = "http://next.invalid";
  try {
    const url = new URL(next, base);
    if (url.origin !== base) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
