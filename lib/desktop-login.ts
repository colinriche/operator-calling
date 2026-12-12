// Signing in the Operator desktop app with a phone number verified here (functions/desktop_login.js).
// The app shows a code and opens /desktop-login?code=...; the person verifies their phone in this
// browser and approves; the server hands the app a one-time sign-in. Nothing of the person's
// sign-in stays in this browser (the page uses its own, in-memory sign-in).

/** No 0/O, 1/I/L (the same alphabet as the server). */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** "k7qm 2xpd" and "K7QM-2XPD" are the same code; anything else is not a code (null). */
export function normalizeDesktopCode(value: string | null | undefined): string | null {
  const s = String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 8) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export type ApproveResult = "approved" | "no_account" | "expired" | "used" | "needs_recent_sign_in" | "rate_limited" | "failed";

/** What desktopLoginApprove's answer means for the page (pure; tested). */
export function approveResultFrom(status: number, body: unknown): ApproveResult {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status === 200) return "approved";
  if (status === 404 && b.error === "no_account") return "no_account";
  if (status === 404) return "expired";
  if (status === 409) return "used";
  if (status === 403 && (b.error === "recent_sign_in_required" || b.error === "phone_sign_in_required")) return "needs_recent_sign_in";
  if (status === 403 && b.error === "account_deleted") return "no_account";
  if (status === 429) return "rate_limited";
  return "failed";
}

export const approveMessages: Record<Exclude<ApproveResult, "approved">, string> = {
  no_account: "There is no Operator account for this phone number. Create one in the Operator phone app first.",
  expired: "This code has expired or is not valid. Close this page and start again in the Operator app on your Mac.",
  used: "This code has already been used. Start again in the Operator app on your Mac.",
  needs_recent_sign_in: "Please verify your phone number again, then approve.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
  failed: "Something went wrong. Please try again.",
};
