/**
 * Server-renderable HTML view of a frozen DocumentSnapshot. Used by the in-app preview,
 * the print view and the customer share page. Renders ONLY from the snapshot (plus
 * pre-signed media URLs), so it always matches the PDF of the same revision.
 */
import type { ReactNode } from "react";
import { legendLines } from "@/components/photos/annotation-geometry";
import { pricingValidityNote, type DocumentSnapshot, type SnapshotBlock, type SnapshotPhoto, type SnapshotPricing, type SnapshotScopeGroup } from "@/lib/contracts/document";
import { cn } from "@/components/ui/cn";
import paper from "./paper.module.css";
import {
  PRIORITY_LABELS,
  PUNCH_STATUS_LABELS,
  SEVERITY_LABELS,
  fmtDate,
  itemQuantityText,
  money,
  photoMetaLine,
  photoNumbers,
  photoRefText,
  quantityText,
  scopeItemDetails,
  scopeItemMetaLine,
} from "./format";

export interface DocumentMediaUrls {
  photos: Record<string, string>;
  logo: string | null;
}

export function DocumentView({
  snapshot: s,
  status,
  snapshotSha256,
  media,
  className,
}: {
  snapshot: DocumentSnapshot;
  status: "draft" | "approved" | "superseded" | string;
  snapshotSha256: string;
  media: DocumentMediaUrls;
  className?: string;
}) {
  const nums = photoNumbers(s);
  const photoById = new Map(s.photos.map((p) => [p.id, p]));
  const scopeShowsAmounts = s.sections.some((sec) => sec.blocks.some((b) => b.type === "scope" && b.showPricing));
  const pricingCurrency = s.sections.flatMap((x) => x.blocks).find((b): b is Extract<SnapshotBlock, { type: "pricing" }> => b.type === "pricing")?.pricing.currency ?? "USD";
  const brand = { "--doc-brand": s.org.brandColor } as React.CSSProperties;

  return (
    <article
      style={brand}
      className={cn(paper.paper, "doc-view relative overflow-hidden rounded-2xl border border-border bg-surface text-text shadow-card print:rounded-none print:border-0 print:shadow-none", className)}
    >
      <div className="h-1.5 w-full bg-[var(--doc-brand)]" aria-hidden />
      <div className="px-5 py-6 sm:px-10 sm:py-9 print:px-0">
        {/* Header */}
        <header className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            {media.logo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={media.logo} alt={s.org.name} className="max-h-12 max-w-[200px] object-contain" />
            ) : (
              <div className={cn("text-xl font-semibold tracking-tight", s.org.branded && "text-[var(--doc-brand)]")}>{s.org.name}</div>
            )}
          </div>
          <div className="text-xs leading-relaxed text-muted sm:text-right">
            {s.org.legalName && s.org.legalName !== s.org.name ? <div>{s.org.legalName}</div> : null}
            {s.org.addressLines.map((l) => (
              <div key={l}>{l}</div>
            ))}
            {[s.org.phone, s.org.email].filter(Boolean).length ? <div>{[s.org.phone, s.org.email].filter(Boolean).join(" · ")}</div> : null}
            {s.org.website ? <div>{s.org.website}</div> : null}
            {s.org.licenseText ? <div>{s.org.licenseText}</div> : null}
          </div>
        </header>

        {/* Title block */}
        <div className="pt-6">
          <div className="text-xs font-semibold tracking-[0.14em] text-[var(--doc-brand)] uppercase">{s.kindLabel}</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-balance sm:text-[28px]">{s.title}</h1>
          <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
            <Meta label="Document no." value={s.number} />
            <Meta label="Revision" value={s.revisionCode} />
            <Meta label="Date" value={fmtDate(s.generatedAt)} />
            <Meta label="Status" value={status === "approved" ? "Approved" : status === "superseded" ? "Superseded" : "Draft — not approved"} />
          </dl>
          <div className="mt-5 grid gap-4 rounded-xl bg-surface-2 p-4 sm:grid-cols-3 print:bg-transparent print:p-0">
            <Party label="Prepared for" lines={s.customer ? [s.customer.name, s.customer.company, ...s.customer.addressLines, s.customer.email, s.customer.phone] : ["—"]} />
            <Party label="Property / project" lines={[...(s.property ? [...(s.property.addressLines.some((l) => l.trim().toLowerCase() === s.property!.name.trim().toLowerCase()) ? [] : [s.property.name]), ...s.property.addressLines] : []), `${s.project.name} (${s.project.referenceNumber})`]} />
            <Party label="Prepared by" lines={[s.org.name, s.preparedBy]} />
          </div>
          {status === "draft" ? <Notice>DRAFT — not approved for delivery. Content may change before approval.</Notice> : null}
          {status === "superseded" ? <Notice>SUPERSEDED — a newer approved revision of this document exists.</Notice> : null}
        </div>

        {/* Body */}
        {s.sections.map((sec) => (
          <section key={sec.id} className="mt-9 break-inside-auto">
            <SectionTitle>{sec.title}</SectionTitle>
            <div className="space-y-5">
              {sec.blocks.map((b, i) => (
                <Block key={i} b={b} />
              ))}
            </div>
          </section>
        ))}

        {s.generalExclusions.length ? (
          <section className="mt-9">
            <SectionTitle>General exclusions</SectionTitle>
            <Bullets items={s.generalExclusions} />
          </section>
        ) : null}
        {s.generalAssumptions.length ? (
          <section className="mt-9">
            <SectionTitle>General assumptions</SectionTitle>
            <Bullets items={s.generalAssumptions} />
          </section>
        ) : null}
        <section className="mt-9">
          <SectionTitle>Limitations</SectionTitle>
          <Bullets items={s.limitations} />
          <Notice>{s.disclaimer}</Notice>
          {s.photos.length ? <p className="mt-3 text-sm text-muted">{s.evidenceNote}</p> : null}
        </section>

        <section className="mt-9 break-inside-avoid rounded-xl border border-border p-5">
          <h3 className="font-semibold">Acknowledgment of review</h3>
          <p className="mt-2 text-[15px] leading-relaxed">{s.acknowledgmentStatement}</p>
          <div className="mt-8 grid gap-6 sm:grid-cols-2">
            <div className="border-t border-muted pt-1 text-xs text-muted">Name</div>
            <div className="border-t border-muted pt-1 text-xs text-muted">Date</div>
          </div>
          <p className="mt-3 text-xs text-muted">This is an acknowledgment of review, not a certified signature. It does not by itself create a contract or accept any price.</p>
        </section>

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted">
          <span>{s.org.branded && s.org.footer ? s.org.footer : s.org.name}</span>
          <span className="tabular">
            {s.revisionCode} · Integrity {snapshotSha256.slice(0, 12)}
          </span>
          {(s.org.poweredBy ?? !s.org.branded) ? <span className="w-full text-subtle">Prepared with PAPORWERK Scope</span> : null}
        </footer>
      </div>
    </article>
  );

  function Block({ b }: { b: SnapshotBlock }): ReactNode {
    switch (b.type) {
      case "heading":
        return <h3 className="text-base font-semibold text-[var(--doc-brand)]">{b.text}</h3>;
      case "paragraph":
        return b.tone === "notice" ? <Notice>{b.text}</Notice> : <p className={cn("whitespace-pre-line text-[15px] leading-relaxed", b.tone === "muted" && "text-muted")}>{b.text}</p>;
      case "keyValues":
        return (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
            {b.items.map((kv) => (
              <Meta key={kv.label} label={kv.label} value={kv.value} />
            ))}
          </dl>
        );
      case "list":
        return (
          <div>
            {b.title ? <h3 className="mb-2 text-sm font-semibold text-[var(--doc-brand)]">{b.title}</h3> : null}
            <Bullets items={b.items} />
          </div>
        );
      case "scope":
        return <ScopeGroups groups={b.groups} showPricing={b.showPricing} showTrace={b.showTrace} showQuantities={b.showQuantities !== false} />;
      case "observations":
        return (
          <div className="space-y-5">
            {b.groups.map((g) => (
              <div key={g.label}>
                <GroupTitle>{g.label}</GroupTitle>
                <ol className="divide-y divide-border border-y border-border">
                  {g.items.map((o, i) => (
                    <li key={o.id} className="grid grid-cols-[2rem_1fr] gap-2 py-3 sm:grid-cols-[2rem_1fr_9rem_5rem]">
                      <span className="text-sm text-muted tabular">{i + 1}</span>
                      <div>
                        <p className="text-[15px] leading-snug">{o.text}</p>
                        <p className="mt-1 text-xs text-muted">{[o.trade, fmtDate(o.recordedAt), o.source === "voice" ? "voice note (verbatim)" : null].filter(Boolean).join(" · ")}</p>
                      </div>
                      <div className="col-start-2 text-sm sm:col-start-auto">
                        {o.kindLabel}
                        {o.severity ? <span className={cn("ml-2 text-xs sm:ml-0 sm:block", o.severity === "major" ? "text-danger" : "text-muted")}>{SEVERITY_LABELS[o.severity] ?? o.severity}</span> : null}
                      </div>
                      <div className="col-start-2 text-xs text-muted sm:col-start-auto">{photoRefText(o.photoIds, nums)}</div>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
        );
      case "punch":
        return (
          <ol className="divide-y divide-border border-y border-border">
            {b.items.map((p) => (
              <li key={p.id} className="grid grid-cols-[2rem_1fr] gap-2 py-3 sm:grid-cols-[2rem_1fr_10rem_6rem]">
                <span className="text-sm text-muted tabular">{p.ref}</span>
                <div>
                  <p className="font-medium">{p.title}</p>
                  {p.description ? <p className="mt-0.5 text-sm">{p.description}</p> : null}
                  <p className="mt-1 text-xs text-muted">
                    {[p.areaName, p.trade, p.priority !== "normal" ? `${PRIORITY_LABELS[p.priority] ?? p.priority} priority` : null, photoRefText(p.photoIds, nums)].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="col-start-2 text-sm sm:col-start-auto">
                  {p.assignee ?? "Unassigned"}
                  {p.dueDate ? <span className="block text-xs text-muted">Due {fmtDate(p.dueDate)}</span> : null}
                </div>
                <div className="col-start-2 text-sm font-medium sm:col-start-auto">
                  {PUNCH_STATUS_LABELS[p.status] ?? p.status}
                  {p.completedAt ? <span className="block text-xs font-normal text-muted">{fmtDate(p.completedAt)}</span> : null}
                </div>
              </li>
            ))}
          </ol>
        );
      case "changeOrder":
        return (
          <div className="space-y-3">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <Meta label="Change order" value={`#${b.number} — ${b.title}`} />
              <Meta label="Reason" value={b.reasonLabel ?? "Not stated"} />
              <Meta
                label="Schedule impact"
                value={b.scheduleImpactDays === null ? "Not stated" : b.scheduleImpactDays === 0 ? "None stated" : `${b.scheduleImpactDays > 0 ? "+" : ""}${b.scheduleImpactDays} day${Math.abs(b.scheduleImpactDays) === 1 ? "" : "s"}`}
              />
              <Meta label="Status at issue" value={b.status.charAt(0).toUpperCase() + b.status.slice(1)} />
            </dl>
            {b.reasonDetail ? <p className="whitespace-pre-line text-[15px] leading-relaxed">{b.reasonDetail}</p> : null}
            {b.description ? <p className="whitespace-pre-line text-[15px] leading-relaxed">{b.description}</p> : null}
          </div>
        );
      case "photos":
        return (
          <div>
            {b.title ? <GroupTitle>{b.title}</GroupTitle> : null}
            <div className={cn("grid gap-4", b.size === "large" ? "sm:grid-cols-2" : "grid-cols-2 sm:grid-cols-3")}>
              {b.photoIds.map((id) => (
                <Figure key={id} p={photoById.get(id)} />
              ))}
            </div>
          </div>
        );
      case "beforeAfter":
        return (
          <div className="space-y-6">
            {b.pairs.map((pr) => (
              <div key={pr.beforeId + pr.afterId} className="break-inside-avoid">
                {pr.areaName ? <GroupTitle>{pr.areaName}</GroupTitle> : null}
                <div className="grid grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <div className="mb-1 text-xs font-semibold tracking-wider text-muted">BEFORE</div>
                    <Figure p={photoById.get(pr.beforeId)} />
                  </div>
                  <div>
                    <div className="mb-1 text-xs font-semibold tracking-wider">AFTER</div>
                    <Figure p={photoById.get(pr.afterId)} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        );
      case "pricing":
        return <Pricing p={b.pricing} showLines={!scopeShowsAmounts} />;
    }
  }

  function ScopeGroups({ groups, showPricing, showTrace, showQuantities }: { groups: SnapshotScopeGroup[]; showPricing: boolean; showTrace: boolean; showQuantities: boolean }) {
    return (
      <div className="space-y-6">
        {groups.map((g) => (
          <div key={g.key}>
            <GroupTitle>
              {g.label} <span className="font-normal text-muted">({g.items.length})</span>
            </GroupTitle>
            <ol className="divide-y divide-border border-y border-border">
              {g.items.map((i) => {
                const meta = scopeItemMetaLine(i, s.options.organizeBy);
                const q = showQuantities ? itemQuantityText(i) : "";
                return (
                  <li key={i.id} className="grid grid-cols-[2.5rem_1fr] gap-x-2 py-3 break-inside-avoid sm:grid-cols-[2.5rem_1fr_8rem_auto]">
                    <span className="pt-0.5 text-sm text-muted tabular">{i.ref}</span>
                    <div className="min-w-0">
                      <p className="font-medium leading-snug">{i.proposedAction}</p>
                      {meta ? <p className="mt-0.5 text-xs text-muted">{meta}</p> : null}
                      <dl className="mt-1.5 space-y-0.5 text-sm">
                        {scopeItemDetails(i, showTrace, nums).map((d) => (
                          <div key={d.label} className={cn(d.tone === "warning" ? "text-warning" : d.tone === "muted" ? "text-muted" : "")}>
                            <dt className="inline font-medium">{d.label}: </dt>
                            <dd className="inline">{d.value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                    <div className={cn("col-start-2 mt-1 text-sm tabular sm:col-start-auto sm:mt-0 sm:text-right", i.quantityMarker && i.quantityMarker !== "≈" && "text-warning")}>{q}</div>
                    {showPricing ? <div className="col-start-2 text-sm font-medium tabular sm:col-start-auto sm:min-w-24 sm:text-right">{i.lineTotal ? money(i.lineTotal, pricingCurrency) : "—"}</div> : null}
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
      </div>
    );
  }

  function Pricing({ p, showLines }: { p: SnapshotPricing; showLines: boolean }) {
    return (
      <div className="space-y-4">
        {showLines ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2 text-left text-xs tracking-wide text-muted uppercase">
                  <th className="px-2 py-2 font-semibold">Ref</th>
                  <th className="px-2 py-2 font-semibold">Description</th>
                  <th className="px-2 py-2 text-right font-semibold">Quantity</th>
                  <th className="px-2 py-2 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {p.lines.map((l) => (
                  <tr key={l.ref} className="align-top">
                    <td className="px-2 py-2 text-muted tabular">{l.ref}</td>
                    <td className="px-2 py-2">
                      {l.description}
                      {l.location ? <span className="block text-xs text-muted">{l.location}</span> : null}
                    </td>
                    <td className="px-2 py-2 text-right whitespace-nowrap tabular">{quantityText(l.quantity, l.unitLabel, l.quantityMarker)}</td>
                    <td className="px-2 py-2 text-right whitespace-nowrap tabular">{money(l.total, p.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <dl className="ml-auto w-full max-w-xs space-y-1 text-sm tabular">
          <Row label="Subtotal" value={money(p.subtotal, p.currency)} />
          {p.discountLabel && p.discount !== "0.00" ? <Row label={p.discountLabel} value={`−${money(p.discount, p.currency)}`} /> : null}
          {p.tax !== "0.00" || p.taxRatePct !== "0" ? <Row label={`Tax (${p.taxRatePct}%)`} value={money(p.tax, p.currency)} /> : null}
          <div className="flex justify-between border-t border-text pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd>{money(p.total, p.currency)}</dd>
          </div>
        </dl>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-[var(--doc-brand)]">Calculation notes</h3>
          <Bullets items={[...p.assumptions, ...(pricingValidityNote(s.kind, p.validDays) ? [pricingValidityNote(s.kind, p.validDays)!] : []), ...(p.notes ? [p.notes] : [])]} />
        </div>
      </div>
    );
  }

  function Figure({ p }: { p: SnapshotPhoto | undefined }) {
    if (!p) return <div className="aspect-[4/3] rounded-lg bg-surface-2" />;
    const url = media.photos[p.id];
    return (
      <figure className="break-inside-avoid">
        <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-border bg-surface-2">
          {url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={url} alt={p.caption ?? `Photo ${nums.get(p.id)}`} loading="lazy" className="size-full object-contain" />
          ) : (
            <div className="flex size-full items-center justify-center text-xs text-subtle">Image unavailable</div>
          )}
          {p.annotated ? <span className="absolute top-2 left-2 rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-white">ANNOTATED</span> : null}
        </div>
        <figcaption className="mt-1.5 space-y-0.5">
          <p className="text-xs text-muted">{photoMetaLine(p, nums.get(p.id))}</p>
          {p.caption ? <p className="text-sm">{p.caption}</p> : null}
          {legendLines(p.markup).length ? (
            <ul className="text-xs text-text" data-testid="doc-markup-legend">
              {legendLines(p.markup).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          ) : null}
          {p.confirmedDescription ? (
            <p className="text-xs text-muted">
              <span className="font-medium">AI-assisted description (confirmed): </span>
              {p.confirmedDescription}
            </p>
          ) : null}
        </figcaption>
      </figure>
    );
  }
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold tracking-wider text-muted uppercase">{label}</dt>
      <dd className="mt-0.5 text-[15px] break-words">{value || "—"}</dd>
    </div>
  );
}
function Party({ label, lines }: { label: string; lines: (string | null | undefined)[] }) {
  const l = lines.filter(Boolean) as string[];
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-semibold tracking-wider text-muted uppercase">{label}</div>
      <div className="mt-1 text-sm leading-relaxed break-words">
        {l.map((x, i) => (
          <div key={i}>{x}</div>
        ))}
      </div>
    </div>
  );
}
function Notice({ children }: { children: ReactNode }) {
  return <div className="mt-4 rounded-lg bg-warning-soft px-4 py-3 text-sm leading-relaxed text-text">{children}</div>;
}
function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-4 flex items-center gap-2.5 text-lg font-semibold tracking-tight break-after-avoid">
      <span className="h-4 w-1 rounded-full bg-[var(--doc-brand)]" aria-hidden />
      {children}
    </h2>
  );
}
function GroupTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 text-sm font-semibold text-[var(--doc-brand)] break-after-avoid">{children}</h3>;
}
function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-[15px] leading-relaxed marker:text-muted">
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}
function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
