"use client";

import { useRef, useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { toast } from "sonner";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { db, storage } from "@/lib/firebase";
import { Button } from "@/components/ui/button";

// The same photo as the app: `profile_images/{uid}.jpg` in Storage, its URL in the
// profile's `imageUrl`. Storage only lets you write your own file, so an account
// whose profile is a linked app account (another uid) changes it in the app.

const MAX_SIDE = 512;

/** The picked image as a JPEG at most 512 px on its longest side. */
async function toJpeg(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read that image"))), "image/jpeg", 0.85));
}

export function ProfilePhoto({ uid, profileDocId, imageUrl, name }: {
  uid: string; profileDocId: string; imageUrl: string; name: string;
}) {
  const [url, setUrl] = useState(imageUrl);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const own = profileDocId === uid;
  const file = ref(storage, `profile_images/${uid}.jpg`);

  async function change(f: File | undefined) {
    if (!f) return;
    if (!f.type.startsWith("image/")) { toast.error("Please choose an image."); return; }
    setBusy(true);
    try {
      await uploadBytes(file, await toJpeg(f), { contentType: "image/jpeg" });
      const next = await getDownloadURL(file);
      await updateDoc(doc(db, "user", profileDocId), { imageUrl: next });
      setUrl(next);
      toast.success("Profile photo updated");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the photo");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await deleteObject(file).catch((e: { code?: string }) => { if (e.code !== "storage/object-not-found") throw e; });
      await updateDoc(doc(db, "user", profileDocId), { imageUrl: "" });
      setUrl("");
      toast.success("Profile photo removed");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't remove the photo");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <div className="w-16 h-16 rounded-full overflow-hidden bg-primary/10 flex items-center justify-center text-primary font-heading font-bold text-xl shrink-0">
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a Storage URL, not a static asset
          <img src={url} alt="Profile photo" className="w-full h-full object-cover" />
        ) : (
          (name.trim()[0] ?? "?").toUpperCase()
        )}
      </div>
      {own ? (
        <div className="flex gap-2">
          <input ref={input} type="file" accept="image/*" className="hidden" aria-label="Profile photo file"
            onChange={(e) => { void change(e.target.files?.[0]); }} />
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />} {url ? "Change photo" : "Add photo"}
          </Button>
          {url && (
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { void remove(); }}>
              <Trash2 className="w-3.5 h-3.5" /> Remove
            </Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Change your photo in the Operator app.</p>
      )}
    </div>
  );
}
