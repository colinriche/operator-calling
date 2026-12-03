import { redirect } from "next/navigation";

// Scheduling one-to-one calls lives in the Operator app; the website never had
// it (this was a placeholder). Old links land on the dashboard.
export default function SchedulePage() {
  redirect("/dashboard");
}
