import { NextResponse } from "next/server";
import { STARTUP_MESSAGES_DOC, validateMessages } from "@/lib/startup-errors";
import { COLLECTIONS } from "@/lib/waitlist/constants";
import { waitlistDb } from "@/lib/waitlist/server";

// GET /api/startup-errors/config - the plain-English messages and help links admins set
// per error code. Public and read-only: the app uses these when it can reach this and its
// own built-in wording when it cannot.

export const runtime = "nodejs";

export async function GET() {
  try {
    const snap = await waitlistDb().collection(COLLECTIONS.settings).doc(STARTUP_MESSAGES_DOC).get();
    const parsed = validateMessages(snap.data()?.messages ?? {});
    return NextResponse.json(
      { messages: parsed.ok ? parsed.messages : {} },
      { headers: { "Cache-Control": "public, max-age=60" } }
    );
  } catch (err) {
    console.error("[startup-errors/config]", err);
    return NextResponse.json({ messages: {} });
  }
}
