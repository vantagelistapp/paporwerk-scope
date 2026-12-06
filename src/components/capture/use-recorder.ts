"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface RecordedChunk {
  blob: Blob;
  mimeType: string;
  extension: string;
  durationMs: number;
  startedAt: Date;
}

export type MicErrorCode = "insecure" | "unsupported" | "denied" | "no_device" | "busy" | "unknown";
export interface MicError {
  code: MicErrorCode;
  message: string;
}

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/ogg;codecs=opus"];

export function pickMimeType(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      /* ignore */
    }
  }
  return ""; // let the browser choose
}

export function extensionFor(mime: string) {
  if (mime.includes("webm")) return "webm";
  if (mime.includes("mp4") || mime.includes("aac") || mime.includes("m4a")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("wav")) return "wav";
  return "webm";
}

/** Checks for an environment problem before asking for the mic. */
export function micPrecheck(): MicError | null {
  if (typeof window === "undefined") return null;
  if (!window.isSecureContext) return { code: "insecure", message: "Recording needs a secure (https) connection. Open the app over https, or type a note instead." };
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
    return { code: "unsupported", message: "This browser can't record audio. Use “Type a note” or upload an audio file instead." };
  return null;
}

function mapMicError(e: unknown): MicError {
  const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError")
    return { code: "denied", message: "Microphone access is blocked. Allow the microphone for this site in your browser settings, then try again." };
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError")
    return { code: "no_device", message: "No microphone was found on this device." };
  if (name === "NotReadableError" || name === "AbortError" || name === "TrackStartError")
    return { code: "busy", message: "The microphone is being used by another app. Close it and try again." };
  return { code: "unknown", message: "Couldn't start the microphone. Try again, or type a note instead." };
}

interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
}

/**
 * MediaRecorder wrapper with: level meter, chunking (`cut()` finalises the current file and keeps
 * recording into a new, independently playable file on the same stream), screen wake lock, and
 * mapped permission errors.
 */
export function useRecorder(onChunk: (chunk: RecordedChunk) => void) {
  const [state, setState] = useState<"idle" | "requesting" | "recording">("idle");
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<MicError | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const partsRef = useRef<Blob[]>([]);
  const chunkStartRef = useRef<number>(0);
  const mimeRef = useRef<string>("");
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const wakeRef = useRef<WakeLockSentinelLike | null>(null);
  const onChunkRef = useRef(onChunk);
  const cancelledRef = useRef(false);
  useEffect(() => {
    onChunkRef.current = onChunk;
  }, [onChunk]);

  const acquireWakeLock = useCallback(async () => {
    const wl = (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wl) return;
    try {
      wakeRef.current = await wl.request("screen");
    } catch {
      /* not allowed (battery saver etc.) */
    }
  }, []);

  /** Start a new MediaRecorder on the live stream. Resolves the finished chunk via onChunk on stop. */
  const startRecorder = useCallback((stream: MediaStream) => {
    const mime = mimeRef.current;
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 48_000 }) : new MediaRecorder(stream);
    const parts: Blob[] = [];
    partsRef.current = parts;
    const started = Date.now();
    chunkStartRef.current = started;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) parts.push(e.data);
    };
    rec.onstop = () => {
      const type = rec.mimeType || mime || parts[0]?.type || "audio/webm";
      const blob = new Blob(parts, { type: type.split(";")[0] });
      if (blob.size > 0 && !cancelledRef.current) {
        onChunkRef.current({ blob, mimeType: blob.type, extension: extensionFor(type), durationMs: Date.now() - started, startedAt: new Date(started) });
      }
    };
    rec.start(1000);
    recorderRef.current = rec;
  }, []);

  const teardown = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    analyserRef.current = null;
    void wakeRef.current?.release().catch(() => undefined);
    wakeRef.current = null;
    setLevel(0);
  }, []);

  const start = useCallback(async (): Promise<boolean> => {
    if (recorderRef.current || streamRef.current) return true;
    const pre = micPrecheck();
    if (pre) {
      setError(pre);
      return false;
    }
    setError(null);
    setState("requesting");
    cancelledRef.current = false;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      setError(mapMicError(e));
      setState("idle");
      return false;
    }
    streamRef.current = stream;
    mimeRef.current = pickMimeType() ?? "";
    try {
      startRecorder(stream);
    } catch {
      teardown();
      setError({ code: "unsupported", message: "This browser couldn't start an audio recording. Try another browser, or type a note." });
      setState("idle");
      return false;
    }
    // Level meter
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        const ac = new AC();
        ctxRef.current = ac;
        const src = ac.createMediaStreamSource(stream);
        const an = ac.createAnalyser();
        an.fftSize = 512;
        an.smoothingTimeConstant = 0.6;
        src.connect(an);
        analyserRef.current = an;
        const buf = new Uint8Array(an.fftSize);
        let last = 0;
        const tick = (t: number) => {
          an.getByteTimeDomainData(buf);
          if (t - last > 66) {
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 3.2));
            last = t;
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }
    } catch {
      /* meter is optional */
    }
    void acquireWakeLock();
    setStartedAt(Date.now());
    setState("recording");
    return true;
  }, [acquireWakeLock, startRecorder, teardown]);

  /** Finalise the current file (emits onChunk) and continue recording into a new one. */
  const cut = useCallback(() => {
    const rec = recorderRef.current;
    const stream = streamRef.current;
    if (!rec || !stream || rec.state === "inactive") return;
    rec.stop();
    try {
      startRecorder(stream);
    } catch {
      recorderRef.current = null;
    }
  }, [startRecorder]);

  /** Stop recording. `discard` drops the current file (e.g. accidental tap). */
  const stop = useCallback(
    (opts: { discard?: boolean } = {}) => {
      cancelledRef.current = !!opts.discard;
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== "inactive") {
        // Stop tracks only after the recorder has flushed its last data.
        rec.addEventListener("stop", () => teardown(), { once: true });
        rec.stop();
      } else teardown();
      setStartedAt(null);
      setState("idle");
    },
    [teardown],
  );

  /** True while a MediaRecorder is capturing (synchronous, unlike `state`). */
  const isActive = useCallback(() => !!recorderRef.current && recorderRef.current.state !== "inactive", []);

  /** ms since the current file started (for auto-chunking). */
  const chunkElapsed = useCallback(() => (recorderRef.current ? Date.now() - chunkStartRef.current : 0), []);

  // Re-acquire the wake lock when returning to the tab mid-recording; stop cleanly on unmount.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible" && recorderRef.current && (!wakeRef.current || wakeRef.current.released)) void acquireWakeLock();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [acquireWakeLock]);
  useEffect(
    () => () => {
      const rec = recorderRef.current;
      recorderRef.current = null;
      if (rec && rec.state !== "inactive") rec.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      void ctxRef.current?.close().catch(() => undefined);
      void wakeRef.current?.release().catch(() => undefined);
    },
    [],
  );

  /** Live Web Audio analyser for the mic stream while recording (null when idle or unsupported). */
  const getAnalyser = useCallback(() => analyserRef.current, []);

  return { state, level, error, setError, startedAt, start, stop, cut, chunkElapsed, isActive, getAnalyser };
}
