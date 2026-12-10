// Browser calling is being built (operator repo: docs/WEB_CALLING_PLAN.md). Until it can
// answer a call, it shows only on the dev project or where NEXT_PUBLIC_WEB_CALLS=1 is set.
import { selectedProject } from "@/lib/firebase-env";

export function webCallsEnabled(): boolean {
  if (process.env.NEXT_PUBLIC_WEB_CALLS === "1") return true;
  try {
    return selectedProject() === "dev";
  } catch {
    return false;
  }
}
