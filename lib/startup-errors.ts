// ─── Startup error reports ───────────────────────────────────────────────────
//
// When the Operator app cannot start it shows an error page and (best effort) tells us
// which error it was. This file is the pure part: what a report may contain, how it is
// cleaned, and how reports are grouped for the admin page. No personal data is accepted:
// no account, no name, no email, no free text beyond a short sanitised error string.

export const STARTUP_INCIDENTS = "startupIncidents";
/** settings/<this>: { messages: { [code]: { title, body, helpUrl } } } */
export const STARTUP_MESSAGES_DOC = "startupErrorMessages";

/** The reference the user sees and the website carries: opaque, 10 characters. */
export const INCIDENT_REF_RE = /^[A-Z2-7]{10}$/;
/** Error codes look like OP-NETWORK, OP-DEVICE-TELECOM, OP-UNKNOWN-1A2B. */
export const ERROR_CODE_RE = /^OP-[A-Z0-9]+(-[A-Z0-9]{1,12})?$/;

export const MAX_REPORT_BYTES = 8 * 1024;
const DETAILS_MAX = 400;

export interface StartupReport {
  ref: string;
  installId: string;
  code: string;
  appVersion: string;
  build: string;
  flavor: string;
  os: string;
  osVersion: string;
  device: string;
  details: string;
}

const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function text(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(CONTROL_RE, "").replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * The technical error text, made safe to keep: emails, long token-like strings, URLs'
 * query strings, phone numbers and file-system paths are blanked, and it is shortened.
 */
export function sanitizeDetails(raw: unknown): string {
  let s = text(raw, 2000);
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  s = s.replace(/https?:\/\/[^\s)"']+/g, (u) => u.split("?")[0].split("#")[0]);
  s = s.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "[token]");
  s = s.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[token]");
  s = s.replace(/\+?\d[\d\s().-]{8,}\d/g, "[number]");
  s = s.replace(/(?:\/(?:Users|home|data|storage|var)\/[^\s)"']+)/g, "[path]");
  return s.slice(0, DETAILS_MAX);
}

export type ReportResult = { ok: true; report: StartupReport } | { ok: false; error: string };

/** Validates a raw request body. Unknown fields are ignored, never stored. */
export function validateReport(body: unknown): ReportResult {
  if (typeof body !== "object" || body === null) return { ok: false, error: "Invalid report." };
  const b = body as Record<string, unknown>;
  const ref = text(b.ref, 10);
  const code = text(b.code, 40);
  const installId = text(b.installId, 64);
  if (!INCIDENT_REF_RE.test(ref)) return { ok: false, error: "Invalid reference." };
  if (!ERROR_CODE_RE.test(code)) return { ok: false, error: "Invalid code." };
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(installId)) return { ok: false, error: "Invalid install id." };
  const flavor = text(b.flavor, 8);
  return {
    ok: true,
    report: {
      ref,
      installId,
      code,
      appVersion: text(b.appVersion, 20),
      build: text(b.build, 12),
      flavor: flavor === "prod" ? "prod" : "dev",
      os: text(b.os, 20),
      osVersion: text(b.osVersion, 20),
      device: text(b.device, 60),
      details: sanitizeDetails(b.details),
    },
  };
}

// ─── Messages by code ────────────────────────────────────────────────────────

export interface MessageOverride {
  title: string;
  body: string;
  helpUrl: string;
}

export const MESSAGE_LIMITS = { title: 80, body: 400 } as const;

/** Only https links, or an empty string (use the app's default). */
export function validHelpUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.trim() === "") return "";
  try {
    const url = new URL(u.trim());
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Cleans a map of overrides from the admin page; invalid entries are rejected as a whole. */
export function validateMessages(
  input: unknown
): { ok: true; messages: Record<string, MessageOverride> } | { ok: false; error: string } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Invalid messages." };
  const out: Record<string, MessageOverride> = {};
  for (const [code, v] of Object.entries(input as Record<string, unknown>)) {
    if (!ERROR_CODE_RE.test(code)) return { ok: false, error: `Invalid code ${code}.` };
    const m = (v ?? {}) as Record<string, unknown>;
    const title = text(m.title, MESSAGE_LIMITS.title);
    const body = text(m.body, MESSAGE_LIMITS.body);
    const helpUrl = validHelpUrl(m.helpUrl);
    if (helpUrl === null) return { ok: false, error: `The help link for ${code} must start with https://` };
    if (!title && !body && !helpUrl) continue; // nothing set: use the app's default
    out[code] = { title, body, helpUrl };
  }
  return { ok: true, messages: out };
}

// ─── Grouping for the admin page ─────────────────────────────────────────────

export interface IncidentRow {
  ref: string;
  code: string;
  device: string;
  os: string;
  osVersion: string;
  appVersion: string;
  build: string;
  flavor: string;
  count: number;
  firstSeen: string | null;
  lastSeen: string | null;
  details: string;
}

export interface IncidentGroup {
  code: string;
  device: string;
  build: string;
  incidents: number;
  occurrences: number;
  firstSeen: string | null;
  lastSeen: string | null;
}

export interface IncidentFilter {
  code?: string;
  device?: string;
  build?: string;
}

const min = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : (a ?? b));
const max = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));

/** Groups incidents by code + device model + build, newest first. */
export function groupIncidents(rows: IncidentRow[], filter: IncidentFilter = {}): IncidentGroup[] {
  const map = new Map<string, IncidentGroup>();
  for (const r of rows) {
    if (filter.code && r.code !== filter.code) continue;
    if (filter.device && r.device !== filter.device) continue;
    if (filter.build && r.build !== filter.build) continue;
    const key = `${r.code}|${r.device}|${r.build}`;
    const g = map.get(key) ?? {
      code: r.code,
      device: r.device,
      build: r.build,
      incidents: 0,
      occurrences: 0,
      firstSeen: null,
      lastSeen: null,
    };
    g.incidents += 1;
    g.occurrences += r.count;
    g.firstSeen = min(g.firstSeen, r.firstSeen);
    g.lastSeen = max(g.lastSeen, r.lastSeen);
    map.set(key, g);
  }
  return [...map.values()].sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));
}
