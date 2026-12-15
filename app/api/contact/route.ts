import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { CONTACT_MESSAGES, validateContact } from "@/lib/contact";
import { sendContactEmail } from "@/lib/email/send";
import { CONTACT_LIMITS, checkRateLimit } from "@/lib/rate-limit";
import { STARTUP_INCIDENTS } from "@/lib/startup-errors";
import { COLLECTIONS } from "@/lib/waitlist/constants";
import { waitlistDb } from "@/lib/waitlist/server";
import { visitorHashFrom } from "@/lib/waitlist/source-code";

// POST /api/contact - public contact form.
//
// The message is saved first and emailed second. Emailing it needs
// CONTACT_EMAIL_SENDING_ENABLED=true (independent of EMAIL_SENDING_ENABLED, which
// governs every other automated email), and SMTP can fail, so the saved copy is
// what guarantees nothing a visitor wrote is lost. The inbox address is read
// here, on the server, and never sent to the browser.

export const runtime = "nodejs";

const INBOX = process.env.CONTACT_EMAIL_TO || "hello@operatorcalling.com";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  // Honeypot: a field no person sees. Answer as if it worked so a bot learns
  // nothing, and send nothing.
  if (typeof body.website === "string" && body.website.trim()) {
    return NextResponse.json({ success: true });
  }

  const result = validateContact(body);
  if (!result.ok) {
    return NextResponse.json(
      { error: "Please check the highlighted fields.", fields: result.errors },
      { status: 400 }
    );
  }
  const { name, email, message, incidentRef, shareDiagnostics } = result.value;

  try {
    const db = waitlistDb();
    const limit = await checkRateLimit(db, COLLECTIONS.rateLimits, {
      scope: "contact_submit",
      identifier: visitorHashFrom(req.headers),
      ...CONTACT_LIMITS.submit,
    });
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many messages. Please try again in a little while." },
        { status: 429 }
      );
    }

    // From the app's error page: the facts come from OUR record of that reference, never
    // from the request, and are attached only if the person agreed on the form.
    let diagnostics: Record<string, string> | undefined;
    let incidentFound = false;
    if (incidentRef) {
      const snap = await db.collection(STARTUP_INCIDENTS).doc(incidentRef).get();
      incidentFound = snap.exists;
      if (snap.exists && shareDiagnostics) {
        const d = snap.data()!;
        diagnostics = {
          code: String(d.code ?? ""),
          device: String(d.device ?? ""),
          os: `${d.os ?? ""} ${d.osVersion ?? ""}`.trim(),
          appVersion: `${d.appVersion ?? ""} (${d.build ?? ""})`,
        };
      }
    }

    const ref = await db.collection(CONTACT_MESSAGES).add({
      name: name || "Not given",
      email,
      message,
      emailStatus: "pending",
      createdAt: FieldValue.serverTimestamp(),
      ...(incidentRef ? { incidentRef, incidentFound, shareDiagnostics: !!shareDiagnostics, ...(diagnostics ? { diagnostics } : {}) } : {}),
    });
    if (incidentRef && incidentFound) {
      // Link the report to the message so the admin page can show "this person wrote in".
      await db.collection(STARTUP_INCIDENTS).doc(incidentRef).set({ contactMessageId: ref.id }, { merge: true });
    }

    const sent = await sendContactEmail({
      to: INBOX,
      replyTo: email || undefined,
      subject: `Operator contact form: ${name || "Not given"}`,
      text:
        `From: ${name || "Not given"} <${email || "no reply address given"}>\n\n${message}\n\n` +
        (incidentRef
          ? `Error reference: ${incidentRef}${incidentFound ? "" : " (report not received yet)"}\n` +
            (diagnostics
              ? `Diagnostics: ${diagnostics.code}, ${diagnostics.device}, ${diagnostics.os}, app ${diagnostics.appVersion}\n`
              : "") +
            "\n"
          : "") +
        `(Saved as contactMessages/${ref.id})`,
    });

    await ref.set(
      { emailStatus: sent.sent ? "sent" : (sent.error ?? "failed") },
      { merge: true }
    );

    // Saved is what counts: a message that could not be emailed is still held.
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("[contact]", err);
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}
