"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/* Minimal Web Speech API typings (not in lib.dom). */
interface SRAlternative {
  transcript: string;
}
interface SRResult {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: SRAlternative;
}
interface SRResultList {
  readonly length: number;
  [i: number]: SRResult;
}
interface SREvent extends Event {
  readonly resultIndex: number;
  readonly results: SRResultList;
}
interface SRErrorEvent extends Event {
  readonly error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: SRErrorEvent) => void) | null;
  onend: (() => void) | null;
}
type SRCtor = new () => SpeechRecognitionLike;

function getCtor(): SRCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechRecognitionSupported() {
  return getCtor() !== null;
}

const join = (parts: string[]) => parts.map((s) => s.trim()).filter(Boolean).join(" ");

/**
 * Live transcript via the browser's speech recognition (free; may use the browser vendor's service).
 * continuous + interim results; restarts automatically when the engine ends while still active.
 * `take()` returns the text recorded so far and starts a fresh segment (used for audio chunks).
 */
export function useSpeech() {
  const [supported, setSupported] = useState(false);
  const [interim, setInterim] = useState("");
  const [finalText, setFinalText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const wantRef = useRef(false);
  const finalsRef = useRef<string[]>([]);
  const interimRef = useRef("");
  // Per engine session: result indices already counted (final) or consumed by take() while interim.
  const countedRef = useRef<Set<number>>(new Set());
  const consumedRef = useRef<Map<number, string>>(new Map());
  const interimIdxRef = useRef<Map<number, string>>(new Map());
  const blockedRef = useRef(false);
  const restartsRef = useRef(0);
  const launchRef = useRef<(lang: string) => void>(() => undefined);

  useEffect(() => {
    // Feature detection must run on the client only (SSR has no window).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSupported(speechRecognitionSupported());
  }, []);

  const sync = () => {
    setFinalText(join(finalsRef.current));
    setInterim(interimRef.current);
  };

  const launch = useCallback((lang: string) => {
    const Ctor = getCtor();
    if (!Ctor || blockedRef.current) return;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = lang;
    countedRef.current = new Set();
    consumedRef.current = new Map();
    interimIdxRef.current = new Map();
    rec.onresult = (e) => {
      restartsRef.current = 0;
      let interimNow = "";
      interimIdxRef.current = new Map();
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0]?.transcript ?? "";
        const consumed = consumedRef.current.get(i);
        if (r.isFinal) {
          if (!countedRef.current.has(i)) {
            countedRef.current.add(i);
            if (consumed === undefined) finalsRef.current.push(text);
            else if (text.startsWith(consumed) && text.length > consumed.length) finalsRef.current.push(text.slice(consumed.length));
          }
        } else {
          const rest = consumed !== undefined && text.startsWith(consumed) ? text.slice(consumed.length) : consumed !== undefined ? "" : text;
          if (rest) {
            interimNow += rest;
            interimIdxRef.current.set(i, text);
          }
        }
      }
      interimRef.current = interimNow;
      sync();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        blockedRef.current = true;
        setError("Live transcription was blocked by the browser. Audio is still being recorded.");
      } else if (e.error === "network") {
        setError("Live transcription needs a connection. Audio is still being recorded.");
      } else if (e.error === "audio-capture") {
        setError("Live transcription couldn't access the microphone.");
      }
    };
    rec.onend = () => {
      // Commit any dangling interim text so nothing said is lost between engine sessions.
      if (interimRef.current.trim()) finalsRef.current.push(interimRef.current);
      interimRef.current = "";
      sync();
      if (recRef.current !== rec) return;
      recRef.current = null;
      if (wantRef.current && !blockedRef.current && restartsRef.current < 50) {
        restartsRef.current++;
        window.setTimeout(() => {
          if (wantRef.current && !recRef.current) launchRef.current(lang);
        }, 150);
      }
    };
    recRef.current = rec;
    try {
      rec.start();
    } catch {
      recRef.current = null;
    }
  }, []);
  useEffect(() => {
    launchRef.current = launch;
  }, [launch]);

  const start = useCallback(
    (lang?: string) => {
      if (!getCtor()) return false;
      wantRef.current = true;
      blockedRef.current = false;
      restartsRef.current = 0;
      finalsRef.current = [];
      interimRef.current = "";
      setError(null);
      sync();
      if (!recRef.current) launch(lang || (typeof navigator !== "undefined" ? navigator.language : "en-US") || "en-US");
      return true;
    },
    [launch],
  );

  /** Text so far (final + current interim), then reset for the next segment. */
  const take = useCallback(() => {
    const text = join([...finalsRef.current, interimRef.current]);
    finalsRef.current = [];
    // Text of still-interim results now belongs to this segment; when those results turn final,
    // only the words added afterwards go to the next segment.
    for (const [i, t] of interimIdxRef.current) consumedRef.current.set(i, t);
    interimIdxRef.current = new Map();
    interimRef.current = "";
    sync();
    return text;
  }, []);

  /** Stop listening; resolves with the remaining text once the engine has flushed final results. */
  const stop = useCallback(async (): Promise<string> => {
    wantRef.current = false;
    const rec = recRef.current;
    if (rec) {
      await new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, 1200);
        const prev = rec.onend;
        rec.onend = () => {
          window.clearTimeout(t);
          prev?.call(rec);
          resolve();
        };
        try {
          rec.stop();
        } catch {
          resolve();
        }
      });
    }
    recRef.current = null;
    return take();
  }, [take]);

  useEffect(
    () => () => {
      wantRef.current = false;
      try {
        recRef.current?.abort();
      } catch {
        /* ignore */
      }
    },
    [],
  );

  return { supported, interim, finalText, error, start, stop, take };
}
