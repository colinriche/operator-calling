// What each signed-in page last loaded, kept in memory for this browser tab.
//
// Going to another page and back used to show a spinner and load everything again.
// Pages now start from what they last showed and refresh quietly behind it.
//
// - Memory only (nothing in localStorage), so it is gone when the tab closes.
// - It belongs to one signed-in person: another uid, or signing out, empties it.

interface Entry {
  value: unknown;
  at: number;
}

const store = new Map<string, Entry>();
let owner: string | null = null;

/** What `key` last held for this person, or undefined. */
export function recall<T>(uid: string | null | undefined, key: string): T | undefined {
  if (!uid || uid !== owner) return undefined;
  return store.get(key)?.value as T | undefined;
}

/** Keep `value` as what `key` shows for this person. */
export function remember<T>(uid: string | null | undefined, key: string, value: T): void {
  if (!uid) return;
  if (uid !== owner) {
    store.clear();
    owner = uid;
  }
  store.set(key, { value, at: Date.now() });
}

/** True when `key` was stored for this person less than `maxAgeMs` ago. */
export function isFresh(uid: string | null | undefined, key: string, maxAgeMs: number): boolean {
  if (!uid || uid !== owner) return false;
  const e = store.get(key);
  return !!e && Date.now() - e.at < maxAgeMs;
}

/** Drop everything (signing out). */
export function forgetAll(): void {
  store.clear();
  owner = null;
}
