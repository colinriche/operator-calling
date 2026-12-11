// Direct 1:1 audio over a P2P WebRTC connection in the browser, signalled in `room/{roomId}`
// exactly as the phone app does (p2p_transport.dart), so browsers and phones call each other.
//
// Reports: callee "ready" once its answer is written; caller "answered" once the answer is
// applied; "connected" / "lost" / "restored" from the peer connection; "remoteEnded" when the
// room is deleted or the partner's heartbeat document goes; "peerLost" when the partner's
// heartbeat goes stale. The caller restarts ICE while the connection is lost.

import {
  addDoc,
  collection,
  deleteField,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
} from "firebase/firestore";
import { Heartbeat } from "./heartbeat";
import { candidateDoc, decideRoom, iceUfrag, newProgress, roomDocFrom } from "./room-protocol";

/** Inbound audio counters; samples is null when the browser does not report them. */
export type InboundAudio = { energy: number; packets: number; bytesSent: number; samples: number | null };

export type TransportSignal = "ready" | "answered" | "connected" | "lost" | "restored" | "remoteEnded" | "peerLost" | "answeredElsewhere";

export interface P2POptions {
  db: Firestore;
  myUid: string;
  roomId: string;
  initiator: boolean;
  configuration: () => Promise<RTCConfiguration>;
  onSignal: (s: TransportSignal) => void;
  onFailed: (why: string) => void;
  /** Where the other side's audio plays. */
  remoteAudio: HTMLAudioElement;
  log: (s: string) => void;
  /** The microphone (tests pass a fake). */
  getMic?: () => Promise<MediaStream>;
  restartEveryMs?: number;
  /**
   * Callee: claims the call before the first answer (WEB-CALL-2). False: another device of
   * this user won, so this side does not answer ("answeredElsewhere").
   */
  claim?: () => Promise<boolean>;
}

export class P2PTransport {
  private pc?: RTCPeerConnection;
  private mic?: MediaStream;
  private heartbeat?: Heartbeat;
  private unsubs: (() => void)[] = [];
  private progress = newProgress();
  private pending: RTCIceCandidateInit[] = [];
  private remoteSet = false;
  private closed = false;
  private everConnected = false;
  private lost = false;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private state?: RTCPeerConnectionState;
  private localTypes = new Map<string, number>();
  private remoteAdded = 0;

  constructor(private o: P2POptions) {}

  private say(s: string) {
    this.o.log(`p2p ${s}`);
  }

  private emit(s: TransportSignal) {
    if (!this.closed) this.o.onSignal(s);
  }

  private get roomRef() {
    return doc(this.o.db, "room", this.o.roomId);
  }

  async start(): Promise<void> {
    const config = await this.o.configuration();
    if (this.closed) return;
    this.say(`ICE servers: ${config.iceServers?.length ?? 0} (${(config.iceServers?.length ?? 0) > 1 ? "STUN + TURN" : "STUN only"})`);
    this.mic = await (this.o.getMic ?? (() => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })))();
    if (this.closed) return this.release();
    this.say("microphone open");
    const pc = new RTCPeerConnection(config);
    this.pc = pc;
    for (const t of this.mic.getAudioTracks()) pc.addTrack(t, this.mic);
    pc.onconnectionstatechange = () => this.onState(pc.connectionState);
    pc.oniceconnectionstatechange = () => this.say(`ice ${pc.iceConnectionState} (local ${this.typesText()}, remote ${this.remoteAdded} added)`);
    pc.ontrack = (e) => {
      this.say(`remote ${e.track.kind} track`);
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      this.o.remoteAudio.srcObject = stream;
      this.o.remoteAudio.play().catch((err) => this.say(`remote audio play blocked: ${err?.name ?? err}`));
    };
    pc.onicecandidate = (e) => {
      if (this.closed || !e.candidate) return;
      const t = / typ (\w+)/.exec(e.candidate.candidate)?.[1] ?? "?";
      this.localTypes.set(t, (this.localTypes.get(t) ?? 0) + 1);
      addDoc(collection(this.roomRef, this.o.initiator ? "callerCandidates" : "calleeCandidates"), candidateDoc(e.candidate.toJSON())).catch((err) =>
        this.say(`candidate write failed: ${err?.code ?? err}`),
      );
    };

    if (this.o.initiator) {
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      if (this.closed) return;
      this.say("offer made");
      await setDoc(this.roomRef, { offer: { type: offer.type, sdp: offer.sdp }, createdAt: serverTimestamp() });
      this.say("room created with the offer");
    } else {
      this.say("waiting for the offer");
    }
    this.unsubs.push(
      onSnapshot(
        this.roomRef,
        (snap) => void this.onRoom(snap.exists(), snap.data()),
        (e) => this.say(`room listen error: ${e.code}`),
      ),
    );
    this.unsubs.push(
      onSnapshot(
        collection(this.roomRef, this.o.initiator ? "calleeCandidates" : "callerCandidates"),
        (snap) => {
          for (const ch of snap.docChanges()) {
            if (ch.type !== "added") continue;
            const d = ch.doc.data() as RTCIceCandidateInit;
            if (this.remoteSet) void this.addCandidate(d);
            else this.pending.push(d);
          }
        },
        (e) => this.say(`candidates listen error: ${e.code}`),
      ),
    );
  }

  private async onRoom(exists: boolean, data: Record<string, unknown> | undefined) {
    if (this.closed) return;
    const action = decideRoom(roomDocFrom(exists, data), this.progress, this.o.initiator);
    const pc = this.pc;
    if (!pc) return;
    try {
      switch (action.kind) {
        case "waitForRoom":
          this.say("room not there yet");
          return;
        case "roomGone":
          this.say("room deleted: the other side ended");
          return this.emit("remoteEnded");
        case "answerOffer": {
          // Marked before any await: a later snapshot must not answer this offer again.
          this.progress.appliedRemoteSdp = action.offer.sdp;
          if (!action.restart && this.o.claim) {
            let won = true;
            try {
              won = await this.o.claim();
            } catch (e) {
              // As the app: a claim that cannot be written (offline, old rules) answers anyway.
              this.say(`claim failed (${e instanceof Error ? e.message : e}): answering anyway`);
            }
            if (this.closed) return;
            if (!won) return this.emit("answeredElsewhere");
          }
          await pc.setRemoteDescription(action.offer as RTCSessionDescriptionInit);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (this.closed) return;
          await updateDoc(this.roomRef, { answer: { type: answer.type, sdp: answer.sdp } });
          this.say(action.restart ? "answered the ICE restart offer" : "answer written");
          await this.drain();
          if (!action.restart) {
            this.emit("ready");
            // The media can come up before the answer's write returns (a phone's slow write):
            // its report then came too early to count, so it is given again.
            if (this.state === "connected") {
              this.say("media was up before the answer was written: reporting it again");
              this.emit("connected");
            }
          }
          return;
        }
        case "applyAnswer":
          this.progress.appliedRemoteSdp = action.answer.sdp;
          await pc.setRemoteDescription(action.answer as RTCSessionDescriptionInit);
          if (action.restart) {
            this.progress.restartPending = false;
            updateDoc(this.roomRef, { iceRestart: deleteField() }).catch(() => {});
            this.say("ICE restart answer applied");
          } else {
            this.say("answer applied");
            await this.drain();
            this.emit("answered");
          }
          return;
        case "nothingNew":
          return;
      }
    } catch (e) {
      this.say(`room step ${action.kind} failed: ${e instanceof Error ? e.message : e}`);
      if ((action.kind === "answerOffer" || action.kind === "applyAnswer") && !action.restart) this.o.onFailed("signalling");
    }
  }

  private async drain() {
    this.remoteSet = true;
    const list = this.pending.splice(0);
    for (const d of list) await this.addCandidate(d);
  }

  private async addCandidate(d: RTCIceCandidateInit) {
    try {
      await this.pc?.addIceCandidate(d);
      this.remoteAdded++;
    } catch (e) {
      this.say(`candidate rejected: ${e instanceof Error ? e.message : e}`);
    }
  }

  private onState(s: RTCPeerConnectionState) {
    if (this.closed) return;
    this.state = s;
    this.say(`connection ${s}`);
    if (s === "connected") {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
      if (!this.everConnected) {
        this.everConnected = true;
        this.heartbeat = new Heartbeat({
          db: this.o.db,
          roomId: this.o.roomId,
          myUid: this.o.myUid,
          onPartnerLeft: () => {
            this.say("partner heartbeat removed: the other side ended");
            this.emit("remoteEnded");
          },
          onPartnerLost: (age) => {
            this.say(`partner heartbeat ${Math.round(age / 1000)} s old`);
            this.emit("peerLost");
          },
          mediaUp: () => !this.closed && this.state === "connected",
          staleWhileDownMs: 45_000,
          log: (m) => this.say(m),
        });
        this.heartbeat.start();
        this.emit("connected");
      } else if (this.lost) {
        this.lost = false;
        this.emit("restored");
      }
      return;
    }
    if (s === "disconnected" || s === "failed") {
      if (!this.everConnected) {
        if (s === "failed") this.o.onFailed("connection failed before it was up");
        return;
      }
      if (!this.lost) {
        this.lost = true;
        this.emit("lost");
      }
      if (this.o.initiator && !this.restartTimer) this.restartTimer = setTimeout(() => void this.restartIce(), 1000);
    }
  }

  private typesText() {
    return this.localTypes.size ? [...this.localTypes].map(([k, v]) => `${v} ${k}`).join(", ") : "none";
  }

  /** Caller: a new offer with fresh ICE credentials, repeated until connected again. */
  private async restartIce() {
    const pc = this.pc;
    if (this.closed || !pc || !this.lost) return;
    try {
      this.progress.answerBeforeRestart = this.progress.appliedRemoteSdp;
      this.progress.restartPending = true;
      const before = pc.localDescription?.sdp;
      pc.restartIce();
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      await updateDoc(this.roomRef, { offer: { type: offer.type, sdp: offer.sdp }, iceRestart: true, restartTimestamp: serverTimestamp() });
      this.say(`ICE restart offer sent (${iceUfrag(offer.sdp) !== iceUfrag(before) ? "new" : "SAME"} ICE credentials)`);
    } catch (e) {
      this.say(`ICE restart failed: ${e instanceof Error ? e.message : e}`);
    }
    this.restartTimer = setTimeout(() => void this.restartIce(), this.o.restartEveryMs ?? 4000);
  }

  setMuted(muted: boolean) {
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !muted;
  }

  /** Inbound audio so far (for the rig, a level meter and the audio keeper): energy, packets, played-out samples. */
  async inboundAudio(): Promise<InboundAudio> {
    let energy = 0;
    let packets = 0;
    let bytesSent = 0;
    let samples: number | null = null;
    const stats = await this.pc?.getStats();
    stats?.forEach((r) => {
      if (r.type === "inbound-rtp" && r.kind === "audio") {
        energy += r.totalAudioEnergy ?? 0;
        packets += r.packetsReceived ?? 0;
        if (typeof r.totalSamplesReceived === "number") samples = (samples ?? 0) + r.totalSamplesReceived;
      }
      if (r.type === "outbound-rtp" && r.kind === "audio") bytesSent += r.bytesSent ?? 0;
    });
    return { energy, packets, bytesSent, samples };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.release();
  }

  private async release() {
    this.closed = true;
    clearTimeout(this.restartTimer);
    for (const u of this.unsubs.splice(0)) u();
    await this.heartbeat?.stop();
    for (const t of this.mic?.getTracks() ?? []) t.stop();
    this.pc?.close();
    this.pc = undefined;
    this.mic = undefined;
    this.o.remoteAudio.srcObject = null;
    this.say("closed");
  }
}
