import { NextRequest, NextResponse } from "next/server";
import { STARTUP_LIMITS, checkRateLimit } from "@/lib/rate-limit";
import { INCIDENT_REF_RE, STARTUP_INCIDENTS } from "@/lib/startup-errors";
import { COLLECTIONS } from "@/lib/waitlist/constants";
import { waitlistDb } from "@/lib/waitlist/server";
import { visitorHashFrom } from "@/lib/waitlist/source-code";

// GET /api/contact/incident?ref=... - what the contact form shows before sending: the few
// safe facts about the reported error. The reference is unguessable (50 bits), the answer
// holds no personal data and no error text, and lookups are rate limited. A reference
// that has not arrived yet answers found:false; the form says so and still sends.

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const ref = (req.nextUrl.searchParams.get("ref") ?? "").toUpperCase();
  if (!INCIDENT_REF_RE.test(ref)) return NextResponse.json({ found: false });
  try {
    const db = waitlistDb();
    const limit = await checkRateLimit(db, COLLECTIONS.rateLimits, {
      scope: "incident_lookup",
      identifier: visitorHashFrom(req.headers),
      ...STARTUP_LIMITS.lookup,
    });
    if (!limit.allowed) return NextResponse.json({ error: "Too many requests." }, { status: 429 });
    const snap = await db.collection(STARTUP_INCIDENTS).doc(ref).get();
    if (!snap.exists) return NextResponse.json({ found: false });
    const d = snap.data()!;
    return NextResponse.json({
      found: true,
      code: d.code,
      device: d.device,
      os: `${d.os} ${d.osVersion}`.trim(),
      appVersion: `${d.appVersion} (${d.build})`,
    });
  } catch (err) {
    console.error("[contact/incident]", err);
    return NextResponse.json({ found: false });
  }
}
