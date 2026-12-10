// Where the calls backend is, for the project this site runs on (lib/firebase-env.ts).
import { firebaseProjectId } from "@/lib/firebase-env";

/** The signalling server (TURN credentials), as the phone app's SIGNAL_HOST per flavour. */
export function signalBaseUrl(): string {
  return firebaseProjectId() === "operator-calling" ? "https://call.operatorcalling.com" : "https://dev-call.operatorcalling.com";
}
