"use client";

import { useEffect, useRef } from "react";

const BARS = 56;

/**
 * Live waveform: mirrored vertical bars drawn on a canvas from a Web Audio AnalyserNode
 * (voice band, loudest in the middle). With no analyser it plays a calm idle animation.
 */
export function Waveform({ getAnalyser, active, className }: { getAnalyser: () => AnalyserNode | null; active: boolean; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const levels = new Float32Array(BARS);
    let freq: Uint8Array<ArrayBuffer> | null = null;
    let raf = 0;
    let color = "#00c8d6";

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const r = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.round(r.width * dpr));
      canvas.height = Math.max(1, Math.round(r.height * dpr));
      color = getComputedStyle(canvas).color || color;
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    const draw = (t: number) => {
      const W = canvas.width;
      const H = canvas.height;
      const mid = H / 2;
      const an = activeRef.current ? getAnalyser() : null;
      if (an) {
        if (!freq || freq.length !== an.frequencyBinCount) freq = new Uint8Array(new ArrayBuffer(an.frequencyBinCount));
        an.getByteFrequencyData(freq);
      }
      const half = (BARS - 1) / 2;
      // Voice energy sits in the low bins: ~90 Hz – 4.5 kHz at 48 kHz / 512-point FFT.
      const lo = 1;
      const hi = freq ? Math.min(freq.length - 1, 48) : 48;
      for (let i = 0; i < BARS; i++) {
        const d = Math.abs(i - half) / half; // 0 at center → 1 at edges
        const envelope = 1 - 0.7 * d * d;
        let target: number;
        if (an && freq) {
          const bin = Math.round(lo + d * (hi - lo));
          const v = (freq[bin] + (freq[Math.max(lo, bin - 1)] ?? 0) + (freq[Math.min(hi, bin + 1)] ?? 0)) / (3 * 255);
          target = Math.min(1, Math.pow(v, 1.4) * 1.5) * envelope;
        } else {
          const s = reduced ? 0.5 : 0.5 + 0.5 * Math.sin(t / 520 + i * 0.42) * Math.sin(t / 900 - i * 0.17);
          target = (0.05 + 0.1 * s) * envelope;
        }
        // Fast attack, slower release.
        levels[i] += (target - levels[i]) * (target > levels[i] ? 0.55 : 0.18);
      }

      g.clearRect(0, 0, W, H);
      const step = W / BARS;
      const bw = Math.max(1.5, step * 0.42);
      g.fillStyle = color;
      g.shadowColor = color;
      g.shadowBlur = Math.round(step * 0.9);
      for (let i = 0; i < BARS; i++) {
        const h = Math.max(bw, levels[i] * (H * 0.92));
        const x = i * step + (step - bw) / 2;
        g.globalAlpha = 0.55 + 0.45 * Math.min(1, levels[i] * 2.2);
        g.beginPath();
        g.roundRect(x, mid - h / 2, bw, h, bw / 2);
        g.fill();
      }
      g.globalAlpha = 0.35;
      g.shadowBlur = 0;
      g.fillRect(0, mid - 0.5, W, 1);
      g.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [getAnalyser]);

  return <canvas ref={canvasRef} aria-hidden className={className ?? "h-40 w-full text-brand"} />;
}
