import { Camera, FileText, LayoutTemplate, Mic, Ruler, User } from "lucide-react";
import { Badge } from "@/components/ui";
import type { ReactNode } from "react";
import type { ScopeItemDetail } from "@/server/services/scope-items";
import { ORIGIN_LABELS, formatQty } from "./types";

const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const fmtDate = (d: Date | string) => new Date(d).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Evidence panel. Everything shown in "Original evidence" is what the user said, photographed or measured;
 * the item's wording above is generated (or typed) and may differ.
 */
export function ScopeEvidence({ detail, origin, photoLinker }: { detail: ScopeItemDetail; origin: string; photoLinker?: ReactNode }) {
  const { transcripts, observations, photos, measurements, templates, instructions } = detail;
  const none = !transcripts.length && !observations.length && !photos.length && !measurements.length && !templates.length && !instructions.length;
  return (
    <div className="space-y-5 text-sm">
      <p className="flex flex-wrap items-center gap-2 text-muted">
        Item source: <Badge tone={origin === "rules" || origin === "ai" ? "info" : "neutral"}>{ORIGIN_LABELS[origin] ?? origin}</Badge>
        {(origin === "rules" || origin === "ai") && <span>The wording above was generated from your notes. Check it against the original below.</span>}
      </p>
      {none && <p className="text-muted">No linked evidence. Link a photo below, or record notes on the Capture tab.</p>}

      {transcripts.length > 0 && (
        <Block icon={<Mic />} title="Original voice notes">
          {transcripts.map((t, i) => (
            <figure key={`${t.transcriptId}${i}`} className="rounded-xl border-l-4 border-brand bg-surface-2 px-3 py-2">
              <blockquote className="text-[15px] text-text">“{t.quote}”</blockquote>
              <figcaption className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted">
                <span>{fmtDate(t.recordedAt)}</span>
                {t.atMs !== null && <span>at {fmtTime(t.atMs)} in recording</span>}
                {t.stale && <span className="text-warning">Transcript edited since — quote is from the original</span>}
              </figcaption>
            </figure>
          ))}
        </Block>
      )}

      {observations.length > 0 && (
        <Block icon={<FileText />} title="Observations">
          {observations.map((o) => (
            <div key={o.id} className="rounded-xl bg-surface-2 px-3 py-2">
              <p className="text-text">“{o.text}”</p>
              <p className="mt-0.5 text-xs text-muted capitalize">{o.kind.replace(/_/g, " ")} · {o.source === "voice" ? "voice" : o.source}</p>
            </div>
          ))}
        </Block>
      )}

      {measurements.length > 0 && (
        <Block icon={<Ruler />} title="Measurements">
          {measurements.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center gap-2">
              <span className="tabular font-medium">{formatQty(m.value, m.unit)}</span>
              <span className="text-muted">{m.label}</span>
              <Badge tone={m.status === "confirmed" ? "success" : "warning"}>{m.status === "confirmed" ? "Confirmed" : m.status === "approximate" ? "Approximate" : "Verify"}</Badge>
              <span className="text-xs text-muted">{m.source === "spoken" ? `spoken${m.rawText ? `: “${m.rawText}”` : ""}` : m.source}</span>
            </div>
          ))}
        </Block>
      )}

      <Block icon={<Camera />} title="Photos">
        {photos.length > 0 ? (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {photos.map((p) => (
              <li key={p.id}>
                <a href={p.displayUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-border">
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
                  <img src={p.thumbUrl} alt={p.caption ?? "Linked photo"} className="aspect-square w-full object-cover" />
                </a>
                <p className="mt-0.5 truncate text-xs text-muted">{p.caption ?? p.phase}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted">No photos linked.</p>}
        {photoLinker}
      </Block>

      {templates.length > 0 && (
        <Block icon={<LayoutTemplate />} title="Template">
          {templates.map((t) => <p key={`${t.templateId}${t.itemKey}`}>From template “{t.name ?? "deleted template"}”</p>)}
        </Block>
      )}
      {instructions.length > 0 && (
        <Block icon={<User />} title="Added by">
          {instructions.map((u, i) => <p key={i}>{u.userName ?? "Team member"} · {fmtDate(u.at)}{u.note ? ` — ${u.note}` : ""}</p>)}
        </Block>
      )}
    </div>
  );
}

function Block({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted uppercase [&>svg]:size-3.5">{icon}{title}</h4>
      {children}
    </div>
  );
}
