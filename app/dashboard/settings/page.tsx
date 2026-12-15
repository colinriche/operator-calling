import type { Metadata } from "next";
import Link from "next/link";
import { TestAudioCard } from "@/components/dashboard/TestAudioCard";
import { BrowserCallsCard } from "@/components/dashboard/BrowserCallsCard";
import { webCallsEnabled } from "@/lib/calls/flag";

export const metadata: Metadata = { title: "Settings" };

// Sign-in is by phone, Google or Apple, so there is no password to change here.
// Deleting an account is a request (30 day restore window) made on the profile page.
export default function SettingsPage() {
  return (
    <div className="max-w-2xl mx-auto">
      <h1 className="font-heading font-bold text-3xl text-foreground mb-2">Settings</h1>
      <p className="text-muted-foreground mb-8">Account and app settings.</p>

      <div className="space-y-4">
        {webCallsEnabled() && <BrowserCallsCard />}
        <TestAudioCard />
        <div className="bg-card rounded-2xl p-5 border border-border/60 flex items-center justify-between">
          <div>
            <p className="font-semibold text-sm text-foreground">Profile and preferences</p>
            <p className="text-xs text-muted-foreground mt-0.5">Name, photo, call limits, privacy and notifications.</p>
          </div>
          <Link href="/dashboard/profile" className="text-xs px-3 py-1.5 rounded-lg border border-border font-medium transition-colors hover:bg-muted">
            Open
          </Link>
        </div>
        <div className="bg-card rounded-2xl p-5 border border-destructive/30 flex items-center justify-between">
          <div>
            <p className="font-semibold text-sm text-destructive">Delete account</p>
            <p className="text-xs text-muted-foreground mt-0.5">Request deletion of your account and data. You can restore it within 30 days.</p>
          </div>
          <Link href="/dashboard/profile#delete-account" className="text-xs px-3 py-1.5 rounded-lg border border-destructive/40 text-destructive font-medium transition-colors hover:bg-destructive/10">
            Delete
          </Link>
        </div>
      </div>
    </div>
  );
}
