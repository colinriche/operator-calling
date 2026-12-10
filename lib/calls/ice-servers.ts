// ICE servers for P2P calls, as the phone app gets them (ice_servers.dart): Google STUN, plus
// the server's TURN credentials (GET /api/turn-credentials, Firebase ID token), cached until
// 30 minutes before they expire. If the server cannot be reached the call goes on with STUN.

import { signalBaseUrl } from "./env";

export const STUN: RTCIceServer = { urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"] };

/** The TURN entry from the server's answer (pure; tested). Null when unusable. */
export function turnFrom(body: unknown): { server: RTCIceServer; ttlSeconds: number } | null {
  if (!body || typeof body !== "object") return null;
  const d = body as Record<string, unknown>;
  const urls = Array.isArray(d.urls) ? d.urls.filter((u): u is string => typeof u === "string") : [];
  if (!urls.length || typeof d.username !== "string" || typeof d.password !== "string") return null;
  const ttl = typeof d.ttl === "number" && d.ttl > 0 ? d.ttl : 86400;
  return { server: { urls, username: d.username, credential: d.password }, ttlSeconds: ttl };
}

let cached: { server: RTCIceServer; until: number } | null = null;

export async function iceConfiguration(idToken: () => Promise<string>, log: (s: string) => void = () => {}): Promise<RTCConfiguration> {
  const servers: RTCIceServer[] = [STUN];
  if (cached && Date.now() < cached.until) {
    servers.push(cached.server);
  } else {
    try {
      const r = await fetch(`${signalBaseUrl()}/api/turn-credentials`, {
        headers: { Authorization: `Bearer ${await idToken()}` },
        signal: AbortSignal.timeout(5000),
      });
      const turn = r.ok ? turnFrom(await r.json()) : null;
      if (turn) {
        cached = { server: turn.server, until: Date.now() + turn.ttlSeconds * 1000 - 30 * 60 * 1000 };
        servers.push(turn.server);
      } else {
        log(`TURN credentials: HTTP ${r.status}, STUN only`);
      }
    } catch (e) {
      log(`TURN credentials failed (${e instanceof Error ? e.name : "error"}), STUN only`);
    }
  }
  return { iceServers: servers };
}
