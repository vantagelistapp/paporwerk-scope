import { AlertTriangle, Camera, Check, FileText, Link2, Mic, Ruler } from "lucide-react";
import { cn } from "@/components/ui/cn";

/** Phone frame. Purely presentational; the whole composition is described by `label` for screen readers. */
export function PhoneFrame({ children, label, className }: { children: React.ReactNode; label: string; className?: string }) {
  return (
    <div role="img" aria-label={label} className={cn("relative mx-auto w-[300px] rounded-[44px] border border-border-strong bg-surface-3 p-2.5 shadow-pop", className)}>
      <div aria-hidden className="overflow-hidden rounded-[36px] border border-border bg-bg">
        <div className="flex h-8 items-center justify-between px-6 text-[10px] font-semibold text-text">
          <span className="tabular">9:41</span>
          <span className="h-4 w-20 rounded-full bg-text/90" />
          <span className="tabular">5G</span>
        </div>
        {children}
      </div>
    </div>
  );
}

function Hl({ children, tone }: { children: React.ReactNode; tone: "brand" | "warn" }) {
  return (
    <mark className={cn("rounded px-0.5 text-text", tone === "brand" ? "bg-brand-soft" : "bg-warning-soft underline decoration-warning decoration-dotted underline-offset-2")}>
      {children}
    </mark>
  );
}

/** Capture screen: live transcript with highlighted spans that become scope items. */
export function CaptureScreen() {
  return (
    <div className="px-4 pt-2 pb-5">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-[10px] font-semibold tracking-wider text-muted uppercase">Quick Scope</p>
          <p className="text-sm font-semibold text-text">Hall bathroom</p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-danger-soft px-2 py-1 text-[10px] font-semibold text-danger">
          <span className="size-1.5 rounded-full bg-danger motion-safe:animate-pulse" />
          REC 01:42
        </span>
      </div>

      <div className="mt-3 rounded-2xl border border-border bg-surface p-3 text-[12px] leading-relaxed text-muted">
        “…<Hl tone="brand">pull the vanity and cap the supplies</Hl>. Tub surround tile comes off, it&apos;s{" "}
        <Hl tone="warn">roughly sixty-two square feet</Hl>. <Hl tone="brand">Swap the fan for a quieter one</Hl>, same duct. Floor tile too, I didn&apos;t measure it…”
      </div>

      <div className="mt-3 flex items-center gap-2 text-[10px] font-semibold tracking-wider text-muted uppercase">
        <span>Extracted · review</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <ul className="mt-2 space-y-2">
        <MiniItem text="Remove vanity, cap supply lines" meta="1 EA" trace="00:42 · Photo 1" />
        <MiniItem text="Remove tub surround tile" meta="62 SF" flag="Approx." trace="01:15" />
        <MiniItem text="Replace exhaust fan, existing duct" meta="1 EA" trace="01:31" />
        <MiniItem text="Install floor tile" meta="— SF" flag="Measure" trace="01:38" warn />
      </ul>

      <div className="mt-4 flex items-center justify-between gap-2">
        <span className="flex size-11 items-center justify-center rounded-full border border-border bg-surface text-muted"><Camera className="size-4" /></span>
        <span className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-brand text-[13px] font-semibold text-brand-fg"><Mic className="size-4" /> Pause</span>
        <span className="flex size-11 items-center justify-center rounded-full border border-border bg-surface text-muted"><Ruler className="size-4" /></span>
      </div>
    </div>
  );
}

function MiniItem({ text, meta, flag, trace, warn }: { text: string; meta: string; flag?: string; trace: string; warn?: boolean }) {
  return (
    <li className={cn("rounded-xl border bg-surface px-3 py-2", warn ? "border-warning/40" : "border-border")}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[12px] leading-snug font-medium text-text">{text}</p>
        <span className="shrink-0 font-mono text-[11px] text-text tabular">{meta}</span>
      </div>
      <div className="mt-1 flex items-center gap-2 text-[10px] text-muted">
        <Link2 className="size-3" /> {trace}
        {flag ? (
          <span className={cn("ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold", warn ? "bg-warning-soft text-warning" : "bg-info-soft text-info")}>
            {warn ? <AlertTriangle className="size-3" /> : null}
            {flag}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** Desktop-ish review card: an item with its full evidence chain. */
export function TraceCard({ className }: { className?: string }) {
  return (
    <div role="img" aria-label="Example scope item showing its source transcript sentence, linked photo, quantity status and approval state" className={cn("rounded-2xl border border-border bg-surface p-5 shadow-pop", className)}>
      <div aria-hidden>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[11px] text-muted">2.1 · Tile</p>
            <p className="mt-0.5 text-[15px] font-semibold text-text">Remove tub surround tile to substrate</p>
          </div>
          <span className="rounded bg-info-soft px-1.5 py-0.5 text-[11px] font-semibold text-info">Approx.</span>
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-3 border-y border-border py-3 text-[12px]">
          <div><dt className="text-muted">Quantity</dt><dd className="font-mono font-medium text-text tabular">62 SF</dd></div>
          <div><dt className="text-muted">Unit price</dt><dd className="font-mono font-medium text-text tabular">$4.50</dd></div>
          <div><dt className="text-muted">Line total</dt><dd className="font-mono font-medium text-text tabular">$279.00</dd></div>
        </dl>
        <p className="mt-4 text-[11px] font-semibold tracking-wider text-muted uppercase">Evidence</p>
        <ul className="mt-2 space-y-2 text-[12px]">
          <li className="flex gap-2.5 rounded-lg bg-surface-2 p-2.5">
            <Mic className="mt-0.5 size-3.5 shrink-0 text-brand" />
            <span className="text-muted"><span className="font-mono text-text">01:15</span> “Tub surround tile comes off, it&apos;s roughly sixty-two square feet.”</span>
          </li>
          <li className="flex gap-2.5 rounded-lg bg-surface-2 p-2.5">
            <Camera className="mt-0.5 size-3.5 shrink-0 text-brand" />
            <span className="text-muted"><span className="font-mono text-text">Photo 2</span> Original preserved · 1 annotation</span>
          </li>
        </ul>
        <div className="mt-4 flex items-center justify-between gap-3">
          <span className="text-[11px] text-muted">Quantity spoken as approximate — confirm before ordering.</span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-success-soft px-2 py-1 text-[11px] font-semibold text-success"><Check className="size-3" /> Approved</span>
        </div>
      </div>
    </div>
  );
}

/** Compact document card used in grids. */
export function DocThumb({ title, number, lines = 5 }: { title: string; number: string; lines?: number }) {
  return (
    <div aria-hidden className="rounded-lg border border-border bg-surface p-4 shadow-card">
      <div className="flex items-center justify-between border-b-2 border-text pb-2">
        <FileText className="size-4 text-muted" />
        <span className="font-mono text-[10px] text-muted">{number}</span>
      </div>
      <p className="mt-3 text-[12px] font-semibold text-text">{title}</p>
      <div className="mt-3 space-y-2">
        {Array.from({ length: lines }, (_, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="h-1.5 w-4 rounded bg-surface-3" />
            <span className="h-1.5 flex-1 rounded bg-surface-3" style={{ maxWidth: `${92 - ((i * 17) % 40)}%` }} />
            <span className="h-1.5 w-6 rounded bg-surface-3" />
          </div>
        ))}
      </div>
    </div>
  );
}
