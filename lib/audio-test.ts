// Settings → "Test audio": a local check of the speaker and the microphone (the app has the same
// screen). Nothing is recorded, stored or sent: the sound is made in the page, and the microphone
// is only measured (never played back, never kept).

/** 20 notes of half a second: C major up and down, then an arpeggio (10 seconds, like the app). */
export const MELODY_HZ = [
  261.63, 293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25, 493.88, 440.0,
  392.0, 349.23, 329.63, 293.66, 261.63, 329.63, 392.0, 523.25, 659.25, 783.99,
];
export const NOTE_SECONDS = 0.5;
export const MELODY_SECONDS = MELODY_HZ.length * NOTE_SECONDS;

/** Root mean square of a block of samples (-1..1). */
export function rms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** 0..1 for the bar: speech sits around 0.02-0.3 of full scale. */
export function meterFrom(level: number): number {
  return Math.min(1, Math.max(0, level * 4));
}

export type MicProblem = "denied" | "unavailable" | "unsupported";

/** Which problem a getUserMedia failure is. */
export function micProblem(e: unknown): MicProblem {
  const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError" || name === "AbortError") return "unavailable";
  return "unavailable";
}

export function micProblemText(p: MicProblem): string {
  switch (p) {
    case "denied":
      return "Operator cannot use your microphone. Click the lock or microphone icon in the address bar, allow the microphone for this site, then try again.";
    case "unsupported":
      return "This browser can't use a microphone here. Try Chrome, Edge, Firefox or Safari.";
    default:
      return "No microphone was found, or it is in use by another app.";
  }
}

/** The line under the bar. `peak` is the loudest bar value seen since the test started. */
export function meterMessage(level: number, peak: number): string {
  if (peak < 0.05) return "Waiting for your voice… say a few words.";
  return level > 0.05 ? "We can hear you." : "We heard you. Speak again to see the bar move.";
}
