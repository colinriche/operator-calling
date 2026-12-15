import type { Metadata } from "next";
import { StartupErrorsPanel } from "@/components/admin/StartupErrorsPanel";

export const metadata: Metadata = { title: "Startup errors" };

export default function AdminStartupErrorsPage() {
  return (
    <div className="max-w-5xl mx-auto">
      <StartupErrorsPanel />
    </div>
  );
}
