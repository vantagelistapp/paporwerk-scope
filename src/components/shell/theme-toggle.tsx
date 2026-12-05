"use client";
import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/components/ui/cn";

type T = "light" | "dark" | "system";
export function applyTheme(t: T) {
  localStorage.setItem("scope-theme", t);
  const d = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", d);
}
export function ThemeToggle() {
  const [t, setT] = useState<T>("system");
  useEffect(() => setT((localStorage.getItem("scope-theme") as T) || "system"), []);
  const opts: { v: T; label: string; Icon: typeof Sun }[] = [
    { v: "light", label: "Light", Icon: Sun },
    { v: "dark", label: "Dark", Icon: Moon },
    { v: "system", label: "System", Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex rounded-xl border border-border bg-surface-2 p-1">
      {opts.map(({ v, label, Icon }) => (
        <button key={v} role="radio" aria-checked={t === v} onClick={() => { setT(v); applyTheme(v); }}
          className={cn("flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm", t === v ? "bg-surface text-text shadow-card" : "text-muted")}>
          <Icon className="size-4" /> {label}
        </button>
      ))}
    </div>
  );
}
