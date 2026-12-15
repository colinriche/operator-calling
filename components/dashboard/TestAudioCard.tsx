"use client";

// Settings → "Test audio": a sound for the speaker, then a live microphone meter. Starts only when
// a button is pressed. Nothing is recorded, stored or sent; the microphone is measured, never played.

import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2 } from "lucide-react";
import { MELODY_HZ, NOTE_SECONDS, MELODY_SECONDS, meterFrom, meterMessage, micProblem, micProblemText, rms } from "@/lib/audio-test";

type AudioCtor = typeof AudioContext;
function audioContextClass(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function TestAudioCard() {
  const [playing, setPlaying] = useState(false);
  const [played, setPlayed] = useState(false);
  const [soundFailed, setSoundFailed] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [peak, setPeak] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);

  const soundCtx = useRef<AudioContext | null>(null);
  const soundTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const micStop = useRef<(() => void) | null>(null);

  const stopSound = useCallback(() => {
    if (soundTimer.current) clearTimeout(soundTimer.current);
    soundTimer.current = null;
    const c = soundCtx.current;
    soundCtx.current = null;
    if (c) void c.close().catch(() => {});
  }, []);

  const stopMic = useCallback(() => {
    micStop.current?.();
    micStop.current = null;
    setMicOn(false);
  }, []);

  useEffect(() => () => { stopSound(); micStop.current?.(); }, [stopSound]);

  async function playSound() {
    const Ctx = audioContextClass();
    setSoundFailed(false);
    if (!Ctx) {
      setSoundFailed(true);
      return;
    }
    stopSound();
    try {
      const ctx = new Ctx();
      soundCtx.current = ctx;
      await ctx.resume(); // allowed: started by a click
      const t0 = ctx.currentTime + 0.05;
      MELODY_HZ.forEach((hz, i) => {
        const start = t0 + i * NOTE_SECONDS;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.35, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + NOTE_SECONDS - 0.03);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + NOTE_SECONDS);
      });
      setPlaying(true);
      soundTimer.current = setTimeout(() => {
        stopSound();
        setPlaying(false);
        setPlayed(true);
      }, MELODY_SECONDS * 1000 + 150);
    } catch {
      stopSound();
      setPlaying(false);
      setSoundFailed(true);
    }
  }

  async function startMic() {
    setMicError(null);
    setLevel(0);
    setPeak(0);
    const Ctx = audioContextClass();
    if (!Ctx || !navigator.mediaDevices?.getUserMedia) {
      setMicError(micProblemText("unsupported"));
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    } catch (e) {
      setMicError(micProblemText(micProblem(e)));
      return;
    }
    const ctx = new Ctx();
    await ctx.resume().catch(() => {});
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser); // not connected to the speakers
    const buf = new Float32Array(analyser.fftSize);
    let stopped = false;
    let peakSeen = 0;
    const timer = setInterval(() => {
      if (stopped) return;
      analyser.getFloatTimeDomainData(buf);
      const v = meterFrom(rms(buf));
      peakSeen = Math.max(peakSeen, v);
      setLevel(v);
      setPeak(peakSeen);
    }, 100);
    micStop.current = () => {
      stopped = true;
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => {});
    };
    setMicOn(true);
  }

  const btn = "inline-flex items-center gap-2 text-xs px-3 py-1.5 rounded-lg border border-border font-medium transition-colors hover:bg-muted disabled:opacity-50";

  return (
    <div className="bg-card rounded-2xl p-5 border border-border/60" data-testid="test-audio-card">
      <p className="font-semibold text-sm text-foreground">Test audio</p>
      <p className="text-xs text-muted-foreground mt-0.5">
        Check your speaker and microphone. Nothing is recorded or saved, and nothing is sent over the internet.
      </p>

      <p className="text-xs font-medium text-foreground mt-4">1. Speaker</p>
      <p className="text-xs text-muted-foreground mt-0.5">Turn your volume up and press the button. You should hear about 10 seconds of musical notes.</p>
      <button type="button" className={`${btn} mt-2`} onClick={playSound} disabled={playing} data-testid="test-audio-play">
        <Volume2 className="w-3.5 h-3.5" /> {playing ? "Playing…" : played ? "Play again" : "Play sound"}
      </button>
      {soundFailed && <p className="text-xs text-destructive mt-2" role="alert">This browser could not play the sound.</p>}
      {played && !playing && !soundFailed && (
        <p className="text-xs text-muted-foreground mt-2">No sound? Check the volume, the mute button and any headphones.</p>
      )}

      <p className="text-xs font-medium text-foreground mt-5">2. Microphone</p>
      <p className="text-xs text-muted-foreground mt-0.5">Press the button and speak. The bar moves with your voice. Your browser may ask to allow the microphone.</p>
      <button type="button" className={`${btn} mt-2`} onClick={micOn ? stopMic : startMic} data-testid="test-audio-mic">
        {micOn ? <Square className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />} {micOn ? "Stop" : "Test microphone"}
      </button>
      {micOn && (
        <div className="mt-3" data-testid="test-audio-meter">
          <div className="h-3 rounded-full bg-muted overflow-hidden" role="progressbar" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}>
            <div className="h-full bg-primary transition-[width] duration-100" style={{ width: `${Math.round(level * 100)}%` }} />
          </div>
          <p className={`text-xs mt-2 ${peak < 0.05 ? "text-muted-foreground" : "text-green-600"}`}>{meterMessage(level, peak)}</p>
        </div>
      )}
      {micError && <p className="text-xs text-destructive mt-3" role="alert">{micError}</p>}
    </div>
  );
}
