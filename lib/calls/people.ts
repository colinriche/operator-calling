// The user's contacts, as the app's Contacts list shows them (contacts_cubit.dart): the
// people in `user.contactIds`, in that order, read 30 at a time; anyone gone is skipped.

import { collection, doc, documentId, getDoc, getDocs, query, where, type Firestore } from "firebase/firestore";

export interface Person {
  id: string;
  name?: string;
  username?: string;
  imageUrl?: string;
  favourite: boolean;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0) : []);

/** "name ?? username ?? fallback", as the app says it. */
export const called = (p: Pick<Person, "name" | "username">, fallback = "this contact") => p.name ?? p.username ?? fallback;

/** In contactIds order; people with no document are dropped (pure; tested). */
export function peopleInOrder(contactIds: string[], favouriteIds: string[], docs: Map<string, Record<string, unknown>>): Person[] {
  const fav = new Set(favouriteIds);
  const out: Person[] = [];
  for (const id of contactIds) {
    const d = docs.get(id);
    if (!d) continue;
    out.push({ id, name: str(d.name), username: str(d.username), imageUrl: str(d.imageUrl), favourite: fav.has(id) });
  }
  return out;
}

export async function loadPeople(db: Firestore, uid: string): Promise<Person[]> {
  const me = (await getDoc(doc(db, "user", uid))).data() ?? {};
  const contactIds = [...new Set(ids(me.contactIds))];
  const docs = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < contactIds.length; i += 30) {
    const chunk = contactIds.slice(i, i + 30);
    const snap = await getDocs(query(collection(db, "user"), where(documentId(), "in", chunk)));
    for (const d of snap.docs) docs.set(d.id, d.data());
  }
  return peopleInOrder(contactIds, ids(me.favouriteIds), docs);
}
