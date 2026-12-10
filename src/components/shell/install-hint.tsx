"use client";
import { useEffect, useState } from "react";
import { Share, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui";
import { isNativeShell } from "@/lib/native";

type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
const DISMISS_KEY = "scope-install-hint-dismissed";

/** Suggests installing the app to the home screen. Hidden when already installed, inside the native app, or dismissed. */
export function InstallHint() {
  const [evt, setEvt] = useState<BIPEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    // Already an app: installed PWA or the iOS / Android store app.
    if (standalone || isNativeShell() || localStorage.getItem(DISMISS_KEY)) return;
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !/crios|fxios/i.test(navigator.userAgent);
    const onPrompt = (e: Event) => { e.preventDefault(); setEvt(e as BIPEvent); setHidden(false); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    const t = setTimeout(() => { if (isIos) { setIos(true); setHidden(false); } }, 0);
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); clearTimeout(t); };
  }, []);

  if (hidden || (!evt && !ios)) return null;
  const dismiss = () => { localStorage.setItem(DISMISS_KEY, "1"); setHidden(true); };
  return (
    <div className="mb-6 flex gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent"><Smartphone className="size-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">Add Scope to your home screen</p>
        {ios ? (
          <p className="mt-0.5 text-sm text-muted">In Safari, tap <Share className="inline size-4 align-text-bottom" aria-label="Share" /> Share, then “Add to Home Screen”. It opens full-screen like an app.</p>
        ) : (
          <>
            <p className="mt-0.5 text-sm text-muted">Open it full-screen in one tap, right from the job site.</p>
            <Button size="md" className="mt-3" onClick={async () => { await evt?.prompt(); const c = await evt?.userChoice; if (c?.outcome === "accepted") setHidden(true); setEvt(null); }}>Install app</Button>
          </>
        )}
      </div>
      <button type="button" aria-label="Dismiss" onClick={dismiss} className="-mt-2 -mr-2 flex size-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-surface-2"><X className="size-5" /></button>
    </div>
  );
}
