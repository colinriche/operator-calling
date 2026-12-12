"use client";

// Approve the Operator desktop app's sign-in (docs: operator repo, functions/desktop_login.js).
// The person verifies their phone number here (SMS), then approves; this page's own Firebase
// sign-in is in memory only and ends when the page is done, so the website's normal session is
// never touched and no account is created.

import { useEffect, useRef, useState } from "react";
import { getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  inMemoryPersistence,
  RecaptchaVerifier,
  setPersistence,
  signInWithPhoneNumber,
  signOut,
  type Auth,
  type ConfirmationResult,
} from "firebase/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { firebaseClientConfig, firebaseProjectId } from "@/lib/firebase-env";
import { approveMessages, approveResultFrom } from "@/lib/desktop-login";

const APP_NAME = "operator-desktop-login";
const functionsUrl = () => `https://us-central1-${firebaseProjectId()}.cloudfunctions.net/sendFcmMessage`;

function loginAuth(): Auth {
  const app: FirebaseApp = getApps().find((a) => a.name === APP_NAME) ?? initializeApp(firebaseClientConfig(), APP_NAME);
  return getAuth(app);
}

function errorText(err: unknown): string {
  const code = (err as { code?: string }).code ?? "";
  const known: Record<string, string> = {
    "auth/invalid-phone-number": "That doesn't look like a valid phone number.",
    "auth/too-many-requests": "Too many attempts - wait a moment before trying again.",
    "auth/code-expired": "The verification code has expired. Please request a new one.",
    "auth/invalid-verification-code": "Incorrect code - please check and try again.",
    "auth/network-request-failed": "Network error - check your connection and try again.",
  };
  return known[code] ?? "Something went wrong - please try again.";
}

const isValidPhone = (v: string) => v.startsWith("+") && v.replace(/\D/g, "").length >= 8;

type Step = "phone" | "otp" | "approve" | "done";

export function DesktopLogin({ code }: { code: string | null }) {
  const [step, setStep] = useState<Step>("phone");
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirmation = useRef<ConfirmationResult | null>(null);
  const recaptcha = useRef<RecaptchaVerifier | null>(null);

  useEffect(() => {
    // Whatever this page signed in ends with the page.
    return () => {
      void signOut(loginAuth()).catch(() => {});
    };
  }, []);

  if (!code) {
    return (
      <div className="space-y-3 text-center">
        <h1 className="text-xl font-semibold">Sign in the Operator desktop app</h1>
        <p className="text-sm text-muted-foreground">
          This page needs the code from the Operator app on your computer. Open the app, choose phone sign-in, and it will bring
          you here.
        </p>
      </div>
    );
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const cleaned = phone.trim();
    if (!isValidPhone(cleaned)) {
      setError("Enter a valid phone number with country code, e.g. +447911123456");
      return;
    }
    setBusy(true);
    try {
      const auth = loginAuth();
      await setPersistence(auth, inMemoryPersistence);
      recaptcha.current ??= new RecaptchaVerifier(auth, "desktop-recaptcha", { size: "invisible" });
      confirmation.current = await signInWithPhoneNumber(auth, cleaned, recaptcha.current);
      setStep("otp");
    } catch (err) {
      setError(errorText(err));
      recaptcha.current?.clear();
      recaptcha.current = null;
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (otp.length !== 6 || !confirmation.current) {
      setError("Please enter the 6-digit code.");
      return;
    }
    setBusy(true);
    try {
      await confirmation.current.confirm(otp);
      setStep("approve");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    setError("");
    setBusy(true);
    try {
      const user = loginAuth().currentUser;
      if (!user) {
        setStep("phone");
        return;
      }
      const r = await fetch(functionsUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ action: "desktopLoginApprove", code }),
      });
      const body = await r.json().catch(() => ({}));
      const result = approveResultFrom(r.status, body);
      if (result === "approved") {
        await signOut(loginAuth()).catch(() => {});
        setStep("done");
      } else {
        setError(approveMessages[result]);
        if (result === "needs_recent_sign_in") setStep("phone");
      }
    } catch {
      setError(approveMessages.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="space-y-1 text-center">
        <h1 className="text-xl font-semibold">Sign in the Operator desktop app</h1>
        {step !== "done" && (
          <p className="text-sm text-muted-foreground">
            The app on your computer is showing this code. Only continue if it matches.
          </p>
        )}
      </div>
      <div className="rounded-lg border bg-card py-3 text-center font-mono text-2xl tracking-widest" aria-label="Sign-in code">
        {code}
      </div>

      <div id="desktop-recaptcha" />

      {step === "phone" && (
        <form onSubmit={sendCode} className="space-y-3">
          <Label htmlFor="phone" className="block text-sm font-medium">
            Phone number
          </Label>
          <Input id="phone" type="tel" autoComplete="tel" placeholder="+44 7911 123456" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Sending..." : "Send verification code"}
          </Button>
        </form>
      )}

      {step === "otp" && (
        <form onSubmit={verify} className="space-y-3">
          <Label htmlFor="otp" className="block text-sm font-medium">
            6-digit code we sent you
          </Label>
          <Input
            id="otp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
          />
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? "Checking..." : "Verify"}
          </Button>
        </form>
      )}

      {step === "approve" && (
        <div className="space-y-3">
          <p className="text-sm">
            Your phone number is verified. Sign in Operator on the computer that shows <strong>{code}</strong>? Only approve if you
            started this yourself.
          </p>
          <Button className="w-full" onClick={approve} disabled={busy}>
            {busy ? "Approving..." : "Approve sign-in"}
          </Button>
        </div>
      )}

      {step === "done" && (
        <p className="text-center text-sm">Done. Go back to the Operator app: it signs in by itself in a few seconds. You can close this page.</p>
      )}

      {error && (
        <p role="alert" className="text-center text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
