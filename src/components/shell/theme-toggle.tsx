"use client";
import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/components/ui/cn";

type T = "light" | "dark" | "system";
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  window.addEventListener("storage", fn);
  return () => { listeners.delete(fn); window.removeEventListener("storage", fn); };
};
const read = (): T => (localStorage.getItem("scope-theme") as T) || "system";

export function applyTheme(t: T) {
  localStorage.setItem("scope-theme", t);
  listeners.forEach((fn) => fn());
  const d = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", d);
}
export function ThemeToggle() {
  const t = useSyncExternalStore(subscribe, read, () => "system" as T);
  const opts: { v: T; label: string; Icon: typeof Sun }[] = [
    { v: "light", label: "Light", Icon: Sun },
    { v: "dark", label: "Dark", Icon: Moon },
    { v: "system", label: "System", Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-xl border border-border bg-surface-2 p-1">
      {opts.map(({ v, label, Icon }) => (
        <button key={v} role="radio" aria-checked={t === v} onClick={() => applyTheme(v)}
          className={cn("flex h-11 items-center gap-1.5 rounded-lg px-3.5 text-sm", t === v ? "bg-surface text-text shadow-card" : "text-muted")}>
          <Icon className="size-4" /> {label}
        </button>
      ))}
    </div>
  );
}
