import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { STARTUP_LIMITS, checkRateLimit } from "@/lib/rate-limit";
import { MAX_REPORT_BYTES, STARTUP_INCIDENTS, validateReport } from "@/lib/startup-errors";
import { COLLECTIONS } from "@/lib/waitlist/constants";
import { waitlistDb } from "@/lib/waitlist/server";
import { visitorHashFrom } from "@/lib/waitlist/source-code";

// POST /api/startup-errors - the app tells us it could not start. Public (the user is not
// signed in and the app's own services may be down), so it is small, validated, rate
// limited per install and per address, and stores no personal data. The same reference
// reported again only raises its count. The app does not wait for this: it is best effort.

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (raw.length > MAX_REPORT_BYTES) return NextResponse.json({ error: "Too large." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const result = validateReport(body);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  const r = result.report;

  try {
    const db = waitlistDb();
    const ip = await checkRateLimit(db, COLLECTIONS.rateLimits, {
      scope: "startup_report_ip",
      identifier: visitorHashFrom(req.headers),
      ...STARTUP_LIMITS.reportIp,
    });
    const inst = await checkRateLimit(db, COLLECTIONS.rateLimits, {
      scope: "startup_report_install",
      identifier: r.installId.slice(0, 32),
      ...STARTUP_LIMITS.reportInstall,
    });
    if (!ip.allowed || !inst.allowed) return NextResponse.json({ error: "Too many reports." }, { status: 429 });

    const doc = db.collection(STARTUP_INCIDENTS).doc(r.ref);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(doc);
      if (snap.exists) {
        // The install id is never stored. A repeat (or a guessed reference) can only raise the
        // count and the last-seen time; it cannot change what the record says.
        tx.update(doc, { count: FieldValue.increment(1), lastSeen: FieldValue.serverTimestamp() });
      } else {
        tx.set(doc, {
          code: r.code,
          device: r.device,
          os: r.os,
          osVersion: r.osVersion,
          appVersion: r.appVersion,
          build: r.build,
          flavor: r.flavor,
          details: r.details,
          count: 1,
          firstSeen: FieldValue.serverTimestamp(),
          lastSeen: FieldValue.serverTimestamp(),
        });
      }
    });
    return NextResponse.json({ ok: true, ref: r.ref });
  } catch (err) {
    console.error("[startup-errors POST]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
