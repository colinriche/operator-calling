// ─── Contact form ────────────────────────────────────────────────────────────
//
// Pure validation, shared by the API route and its tests. The destination
// address is deliberately not here: it lives only in the server route, so it
// never ships in any page's HTML or JavaScript.

export const CONTACT_MESSAGES = "contactMessages";

export const CONTACT_LIMITS_TEXT = {
  nameMax: 100,
  emailMax: 320,
  messageMin: 10,
  messageMax: 5000,
} as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Control characters other than tab and newline. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export interface ContactInput {
  name: string;
  email: string;
  message: string;
  /** From the app's startup-error page: the opaque reference of the reported error. */
  incidentRef?: string;
  /** The person agreed to send the diagnostic facts shown on the form. */
  shareDiagnostics?: boolean;
}

export type ContactErrors = Partial<Record<keyof ContactInput, string>>;

function clean(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(CONTROL_RE, "").trim().slice(0, max)
    : "";
}

/** Same shape as the reference the app shows (lib/startup-errors.ts INCIDENT_REF_RE). */
const INCIDENT_REF_RE = /^[A-Z2-7]{10}$/;

/**
 * Validates a raw request body. Returns cleaned values or per-field errors. A message that
 * comes with an incident reference (from the app's error page) needs only the message:
 * name and email are optional, and an email, when given, must be valid.
 */
export function validateContact(
  body: Record<string, unknown>
): { ok: true; value: ContactInput } | { ok: false; errors: ContactErrors } {
  const refRaw = typeof body.incidentRef === "string" ? body.incidentRef.trim().toUpperCase() : "";
  const incidentRef = INCIDENT_REF_RE.test(refRaw) ? refRaw : undefined;

  // A name goes into a subject line, so it is flattened to one line.
  const name = clean(body.name, CONTACT_LIMITS_TEXT.nameMax).replace(/\s+/g, " ");
  const email = clean(body.email, CONTACT_LIMITS_TEXT.emailMax);
  const message = clean(body.message, CONTACT_LIMITS_TEXT.messageMax);

  const errors: ContactErrors = {};
  if (!name && !incidentRef) errors.name = "Enter your name.";
  if (email ? !EMAIL_RE.test(email) : !incidentRef) errors.email = "Enter a valid email address.";
  if (message.length < CONTACT_LIMITS_TEXT.messageMin) {
    errors.message = `Write a message of at least ${CONTACT_LIMITS_TEXT.messageMin} characters.`;
  }

  return Object.keys(errors).length > 0
    ? { ok: false, errors }
    : {
        ok: true,
        value: {
          name,
          email,
          message,
          ...(incidentRef ? { incidentRef, shareDiagnostics: body.shareDiagnostics === true } : {}),
        },
      };
}
