"use client";

import { useEffect, useState } from "react";
import { CheckCircle, Loader2 } from "lucide-react";
import type { ContactErrors } from "@/lib/contact";

const inputClass =
  "w-full px-3 rounded-lg border border-border bg-background text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/40";

const REF_RE = /^[A-Z2-7]{10}$/;

interface IncidentFacts {
  found: boolean;
  code?: string;
  device?: string;
  os?: string;
  appVersion?: string;
}

export function ContactForm() {
  // From the app's error page: /faq?ref=XXXXXXXXXX#contact. Only this opaque reference is in
  // the link; the facts below are looked up from our own record of it.
  const [incidentRef, setIncidentRef] = useState("");
  const [facts, setFacts] = useState<IncidentFacts | null>(null);
  const [shareDiagnostics, setShareDiagnostics] = useState(true);
  useEffect(() => {
    const ref = (new URLSearchParams(window.location.search).get("ref") ?? "").toUpperCase();
    if (!REF_RE.test(ref)) return;
    setIncidentRef(ref);
    fetch(`/api/contact/incident?ref=${ref}`)
      .then((r) => r.json() as Promise<IncidentFacts>)
      .then(setFacts)
      .catch(() => setFacts({ found: false }));
  }, []);

  // Signed in already? Offer the name and email from the person's OWN session in this browser.
  // Nothing is looked up on a server, nothing is in the link, and an anonymous visitor gets
  // nothing. It only fills empty boxes, and they can change or clear them before sending.
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    if (!incidentRef) return;
    let off: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const [{ auth }, { onAuthStateChanged }] = await Promise.all([import("@/lib/firebase"), import("firebase/auth")]);
      if (cancelled) return;
      off = onAuthStateChanged(auth, (u) => {
        if (!u) return;
        if (u.displayName) setName((cur) => cur || u.displayName!);
        if (u.email) setEmail((cur) => cur || u.email!);
        if (u.displayName || u.email) setPrefilled(true);
      });
    })().catch(() => undefined);
    return () => { cancelled = true; off?.(); };
  }, [incidentRef]);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [errors, setErrors] = useState<ContactErrors>({});
  const [formError, setFormError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError("");
    setStatus("sending");
    try {
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, message, website: honeypot, ...(incidentRef ? { incidentRef, shareDiagnostics } : {}) }),
      });
      const data = (await res.json()) as { error?: string; fields?: ContactErrors };
      if (!res.ok) {
        if (data.fields) setErrors(data.fields);
        setFormError(data.error ?? "Something went wrong. Please try again.");
        setStatus("idle");
        return;
      }
      setStatus("sent");
    } catch {
      setFormError("Could not send your message. Check your connection and try again.");
      setStatus("idle");
    }
  }

  if (status === "sent") {
    return (
      <div className="bg-card rounded-2xl border border-border/60 p-8 text-center">
        <CheckCircle className="w-10 h-10 text-primary mx-auto mb-3" aria-hidden="true" />
        <h3 className="font-heading font-semibold text-lg text-foreground mb-1">
          Message sent
        </h3>
        <p className="text-sm text-muted-foreground">
          {email
            ? "Thanks - we'll reply to the email address you gave."
            : "Thanks - we have your message. You did not give an email address, so we cannot reply."}
          {incidentRef && (
            <span className="block mt-2">
              Your reference is <strong>{incidentRef}</strong>.
            </span>
          )}
        </p>
      </div>
    );
  }

  const errorClass = "text-xs text-destructive mt-1.5";

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="bg-card rounded-2xl border border-border/60 p-6 sm:p-8 space-y-5 text-left"
    >
      {/* Honeypot: hidden from people, tempting to bots. */}
      <div aria-hidden="true" className="absolute -left-[9999px] w-px h-px overflow-hidden">
        <label htmlFor="contact-website">Website</label>
        <input
          id="contact-website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
        />
      </div>

      {incidentRef && (
        <div data-testid="contact-diagnostics" className="rounded-xl border border-border bg-muted/40 p-4 text-sm space-y-2">
          <p className="font-medium text-foreground">
            You came here from an error in the Operator app. Reference: <strong>{incidentRef}</strong>
          </p>
          {facts?.found ? (
            <>
              <p className="text-muted-foreground">If you leave this ticked, we will send these details with your message:</p>
              <ul className="text-muted-foreground list-disc pl-5">
                <li>Error code: {facts.code}</li>
                <li>Device: {facts.device}</li>
                <li>Operating system: {facts.os}</li>
                <li>App version: {facts.appVersion}</li>
              </ul>
              <label className="flex items-center gap-2 text-foreground">
                <input type="checkbox" checked={shareDiagnostics} onChange={(e) => setShareDiagnostics(e.target.checked)} />
                Send these details with my message
              </label>
            </>
          ) : facts ? (
            <p className="text-muted-foreground">
              We have not received the report for this reference yet (the app may be offline). You can still write to us:
              we will send the reference and match it when the report arrives.
            </p>
          ) : (
            <p className="text-muted-foreground">Checking…</p>
          )}
          <p className="text-muted-foreground">No account details, passwords or logs are included.</p>
        </div>
      )}

      {prefilled && (
        <p data-testid="contact-prefilled" className="text-xs text-muted-foreground">
          We filled in your name and email from your signed-in account. Change or clear them if you prefer.
        </p>
      )}

      <div>
        <label htmlFor="contact-name" className="block text-sm font-medium text-foreground mb-1.5">
          Name{incidentRef ? " (optional)" : ""}
        </label>
        <input
          id="contact-name"
          type="text"
          autoComplete="name"
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={!!errors.name}
          className={`${inputClass} h-11`}
        />
        {errors.name && <p className={errorClass}>{errors.name}</p>}
      </div>

      <div>
        <label htmlFor="contact-email" className="block text-sm font-medium text-foreground mb-1.5">
          Email{incidentRef ? " (optional, only if you would like a reply)" : ""}
        </label>
        <input
          id="contact-email"
          type="email"
          autoComplete="email"
          maxLength={320}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={!!errors.email}
          placeholder="you@example.com"
          className={`${inputClass} h-11`}
        />
        {errors.email && <p className={errorClass}>{errors.email}</p>}
      </div>

      <div>
        <label htmlFor="contact-message" className="block text-sm font-medium text-foreground mb-1.5">
          Message
        </label>
        <textarea
          id="contact-message"
          rows={6}
          maxLength={5000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-invalid={!!errors.message}
          className={`${inputClass} py-2.5 resize-y`}
        />
        {errors.message && <p className={errorClass}>{errors.message}</p>}
      </div>

      {formError && (
        <p role="alert" className="text-sm text-destructive bg-destructive/10 px-4 py-3 rounded-lg">
          {formError}
        </p>
      )}

      <button
        type="submit"
        disabled={status === "sending"}
        className="w-full h-12 rounded-xl gradient-gold border-0 text-primary-foreground font-heading font-semibold text-base hover:opacity-90 transition-opacity disabled:opacity-60 flex items-center justify-center gap-2"
      >
        {status === "sending" ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Sending…
          </>
        ) : (
          "Send message"
        )}
      </button>
    </form>
  );
}
