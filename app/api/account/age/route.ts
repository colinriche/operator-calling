import { NextRequest, NextResponse } from "next/server";
import { getAdminServices } from "@/lib/firebase-admin";
import { checkAge } from "@/lib/account-age";

/**
 * A new account's age range and 18+ declaration (adults only, 2026-12-10). Asked before the
 * profile is made (components/auth/SignInChoices.tsx). Stored in matching_state/{uid}, as the
 * app's matchingSetAge does, never on the user document.
 */
export async function POST(req: NextRequest) {
  const idToken = (req.headers.get("authorization") ?? "").replace("Bearer ", "").trim();
  if (!idToken) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });

  const { db, adminAuth } = getAdminServices();
  let uid: string;
  try {
    uid = (await adminAuth.verifyIdToken(idToken)).uid;
  } catch {
    return NextResponse.json({ error: "Invalid token" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const age = checkAge(body);
  if (!age.ok) return NextResponse.json({ error: age.message, code: age.code }, { status: 400 });

  try {
    await db
      .collection("matching_state")
      .doc(uid)
      .set({ ageRange: age.ageRange, adultConfirmedAtMs: Date.now() }, { merge: true });
  } catch (err) {
    console.error("account/age: write failed:", err);
    return NextResponse.json({ error: "Could not save. Please try again." }, { status: 500 });
  }
  return NextResponse.json({ ageRange: age.ageRange });
}
