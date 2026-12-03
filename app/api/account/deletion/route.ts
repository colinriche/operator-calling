import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { firebaseProjectId } from "@/lib/firebase-admin";
import {
  DELETION_REQUESTS,
  resolveAccount,
  toDeletionRequestView,
  type DeletionRequestType,
} from "@/lib/account-deletion";

// GET  /api/account/deletion - the signed-in person's deletion request, if any.
// POST /api/account/deletion - { action: "delete" | "permanent" | "restore" }
//
// Never deletes anything. "delete" and "permanent" file a request for the super
// admin to process by hand; "restore" withdraws it inside the 30 day window.
// Filing and withdrawing go through the app's function (see POST).

export const runtime = "nodejs";

function fail(err: unknown) {
  console.error("[account/deletion]", err);
  return NextResponse.json({ error: "Server error" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  try {
    const profileDocId = req.nextUrl.searchParams.get("profileDocId") ?? undefined;
    const account = await resolveAccount(req, profileDocId);
    if ("error" in account) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }
    const snap = await account.db.collection(DELETION_REQUESTS).doc(account.primaryId).get();
    return NextResponse.json({
      request: snap.exists ? toDeletionRequestView(snap.id, snap.data() ?? {}) : null,
    });
  } catch (err) {
    return fail(err);
  }
}

// The app and the website share one deletion request. It is filed and withdrawn
// by the app's function (sendFcmMessage: requestAccountDeletion /
// cancelAccountDeletion), called with the person's own ID token, so the
// account is switched off the same way from either side: the function writes
// deletionRequests/{uid} AND user.deletion, which the app watches ("Account
// scheduled for deletion"). The website only adds what the app has no button
// for: escalating a pending request to a permanent one.
const ACCOUNT_FUNCTION_URL = () =>
  `https://us-central1-${firebaseProjectId()}.cloudfunctions.net/sendFcmMessage`;

async function callAccountFunction(token: string, body: Record<string, unknown>) {
  const res = await fetch(ACCOUNT_FUNCTION_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  return { ok: res.ok, status: res.status, error: data.error, code: data.code };
}

export async function POST(req: NextRequest) {
  let body: { action?: string; profileDocId?: string; reason?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  try {
    const account = await resolveAccount(req, body.profileDocId);
    if ("error" in account) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }
    if (body.action !== "delete" && body.action !== "permanent" && body.action !== "restore") {
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
    // The function acts on the signed-in uid. An older web sign-in linked to a
    // different app profile cannot request it from here.
    if (account.primaryId !== account.uid) {
      return NextResponse.json(
        { error: "Please request deletion from the Operator app, where your account lives." },
        { status: 409 }
      );
    }
    const token = (req.headers.get("authorization") ?? "").replace("Bearer ", "").trim();
    const ref = account.db.collection(DELETION_REQUESTS).doc(account.primaryId);

    if (body.action === "restore") {
      const r = await callAccountFunction(token, { action: "cancelAccountDeletion" });
      if (!r.ok) return NextResponse.json({ error: r.error ?? "Could not restore the account." }, { status: r.status });
    } else {
      const reason = (body.reason ?? "").trim().slice(0, 500);
      const current = (await ref.get()).data();
      if (current?.status !== "pending") {
        const r = await callAccountFunction(token, {
          action: "requestAccountDeletion",
          source: "website",
          ...(reason ? { reason } : {}),
        });
        if (!r.ok) return NextResponse.json({ error: r.error ?? "Could not request deletion." }, { status: r.status });
      }
      // Asking again can only escalate to permanent; the date and restore
      // deadline stay as the function set them.
      if (body.action === "permanent") {
        const requestType: DeletionRequestType = "permanent_deletion";
        await ref.set(
          { requestType, ...(reason ? { reason } : {}), updatedAt: FieldValue.serverTimestamp() },
          { merge: true }
        );
      }
    }
    return NextResponse.json({
      request: toDeletionRequestView(ref.id, (await ref.get()).data() ?? {}),
    });
  } catch (err) {
    return fail(err);
  }
}
