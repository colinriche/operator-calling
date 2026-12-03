// Call numbers for the admin pages, from what the app's call stack records.
//
// `call_logs` has exactly one record per call (direct, operator, auto and group
// legs), with `status` completed / missed / cancelled and `startedAt`. The
// per-person `callHistory` is not used: it holds up to one record per participant.
//
// A group's own calls are its scheduled group calls that started: every start
// makes a `group_calls` record carrying the `scheduledCallId`. Those records end
// without an outcome (no join or end is written back), so a group's call length
// and connection rate have no source and are not shown.

export interface CallLogRow {
  startedAt: Date | null;
  status: string;
}

export interface CallLogSummary {
  callsToday: number;
  completedCalls30d: number;
  failedCalls30d: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function startOfMonth(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

export function thirtyDaysBefore(now: Date): Date {
  return new Date(now.getTime() - 30 * DAY_MS);
}

/** Calls today, and completed / failed (missed or cancelled) in the last 30 days. */
export function summariseCallLogs(rows: CallLogRow[], now: Date): CallLogSummary {
  const today = startOfDay(now);
  const since = thirtyDaysBefore(now);
  let callsToday = 0;
  let completedCalls30d = 0;
  let failedCalls30d = 0;
  for (const row of rows) {
    if (!row.startedAt || row.startedAt > now) continue;
    if (row.startedAt >= today) callsToday += 1;
    if (row.startedAt < since) continue;
    if (row.status === "completed") completedCalls30d += 1;
    else if (row.status === "missed" || row.status === "cancelled") failedCalls30d += 1;
  }
  return { callsToday, completedCalls30d, failedCalls30d };
}

/** Share of answered calls, e.g. "87%"; "-" when there were none. */
export function connectionRate(completed: number, failed: number): string {
  const total = completed + failed;
  return total === 0 ? "-" : `${Math.round((completed / total) * 100)}%`;
}

/** Firestore `in` takes at most 30 values. */
export function chunks<T>(items: T[], size = 30): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
