"use client";

import { useEffect, useState } from "react";
import { collection, getDocs, limit, orderBy, query } from "firebase/firestore";
import { X } from "lucide-react";
import { db } from "@/lib/firebase";
import { Input } from "@/components/ui/input";
import { GROUP_INTERESTS_MAX, isValidInterest, sanitizeInterest } from "@/lib/group-interests";

/** Chips for the chosen interests, the most used ones to add, and a box for your own. */
export function InterestsPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const [popular, setPopular] = useState<string[]>([]);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    let live = true;
    getDocs(query(collection(db, "interests"), orderBy("usageCount", "desc"), limit(16)))
      .then((snap) => {
        if (live) setPopular(snap.docs.map((d) => d.data().name).filter((n): n is string => typeof n === "string"));
      })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  const has = (s: string) => value.some((v) => v.toLowerCase() === s.toLowerCase());
  const add = (raw: string) => {
    const s = sanitizeInterest(raw);
    if (!isValidInterest(s) || has(s) || value.length >= GROUP_INTERESTS_MAX) return;
    onChange([...value, s]);
  };
  const full = value.length >= GROUP_INTERESTS_MAX;

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Group interests">
          {value.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => onChange(value.filter((x) => x !== v))}
              aria-label={`Remove ${v}`}
              className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary font-medium"
            >
              {v} <X className="w-3 h-3" />
            </button>
          ))}
        </div>
      )}
      {!full && popular.filter((p) => !has(p)).length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {popular.filter((p) => !has(p)).slice(0, 8).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => add(p)}
              className="text-xs px-2.5 py-1 rounded-full border border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
            >
              + {p}
            </button>
          ))}
        </div>
      )}
      <Input
        value={draft}
        disabled={full}
        placeholder={full ? `Up to ${GROUP_INTERESTS_MAX} interests` : "Add an interest and press Enter"}
        aria-label="Add an interest"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add(draft);
            setDraft("");
          }
        }}
      />
    </div>
  );
}
