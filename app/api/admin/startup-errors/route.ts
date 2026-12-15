import { NextRequest, NextResponse } from "next/server";
import { FieldValue, type Timestamp } from "firebase-admin/firestore";
import { requireAdmin } from "@/lib/admin-auth";
import {
  STARTUP_INCIDENTS,
  STARTUP_MESSAGES_DOC,
  validateMessages,
  type IncidentRow,
} from "@/lib/startup-errors";
import { COLLECTIONS } from "@/lib/waitlist/constants";
import { waitlistDb } from "@/lib/waitlist/server";

// GET /api/admin/startup-errors - the newest incidents and the saved messages.
// PUT /api/admin/startup-errors - save the plain-English message and help link per code.

export const runtime = "nodejs";

const iso = (t: unknown) => (t && typeof (t as Timestamp).toDate === "function" ? (t as Timestamp).toDate().toISOString() : null);

export async function GET(req: NextRequest) {
  const caller = await requireAdmin(req);
  if (!caller) return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  try {
    const db = waitlistDb();
    const [snap, msg] = await Promise.all([
      db.collection(STARTUP_INCIDENTS).orderBy("lastSeen", "desc").limit(500).get(),
      db.collection(COLLECTIONS.settings).doc(STARTUP_MESSAGES_DOC).get(),
    ]);
    const incidents: (IncidentRow & { hasContact: boolean })[] = snap.docs.map((d) => {
      const x = d.data();
      return {
        ref: d.id,
        code: String(x.code ?? ""),
        device: String(x.device ?? ""),
        os: String(x.os ?? ""),
        osVersion: String(x.osVersion ?? ""),
        appVersion: String(x.appVersion ?? ""),
        build: String(x.build ?? ""),
        flavor: String(x.flavor ?? ""),
        count: Number(x.count ?? 1),
        firstSeen: iso(x.firstSeen),
        lastSeen: iso(x.lastSeen),
        details: String(x.details ?? ""),
        hasContact: !!x.contactMessageId,
      };
    });
    return NextResponse.json({ incidents, messages: msg.data()?.messages ?? {} });
  } catch (err) {
    console.error("[admin/startup-errors GET]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const caller = await requireAdmin(req);
  if (!caller) return NextResponse.json({ error: "Admin role required" }, { status: 403 });
  let body: { messages?: unknown };
  try {
    body = (await req.json()) as { messages?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const parsed = validateMessages(body.messages);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    await waitlistDb()
      .collection(COLLECTIONS.settings)
      .doc(STARTUP_MESSAGES_DOC)
      .set({ messages: parsed.messages, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
    return NextResponse.json({ ok: true, messages: parsed.messages });
  } catch (err) {
    console.error("[admin/startup-errors PUT]", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
