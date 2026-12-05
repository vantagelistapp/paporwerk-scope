import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/marketing/legal";
import { pageMeta } from "@/components/marketing/seo";

export const metadata: Metadata = pageMeta(
  "/limitations",
  "Limitations",
  "What PAPORWERK Scope does not do: no structural, engineering, environmental or code inspections; no identification of mold, asbestos or lead; AI may be wrong; acknowledgments are not signatures; offline limits.",
);

const TOC = [
  { id: "not-inspection", label: "Not an inspection" },
  { id: "hazards", label: "Hazardous materials" },
  { id: "ai", label: "AI can be wrong" },
  { id: "measurements", label: "Measurements" },
  { id: "pricing", label: "Pricing" },
  { id: "acknowledgments", label: "Acknowledgments" },
  { id: "photos", label: "Photos & captions" },
  { id: "offline", label: "Offline limits" },
  { id: "scope", label: "What Scope isn't" },
];

export default function LimitationsPage() {
  return (
    <LegalPage
      eyebrow="Limitations"
      title="What Scope does not do"
      toc={TOC}
      intro={<p>Being clear about limits is part of being trustworthy. Please read this before relying on Scope documents for anything safety-critical, legal or financial.</p>}
    >
      <h2 id="not-inspection">Not a structural, engineering, environmental or code inspection</h2>
      <p>Scope records what a user saw, said and photographed. It does not assess structural adequacy, load paths, foundations, fire safety, electrical or gas safety, or compliance with building codes, and it never issues engineering conclusions. A condition report produced with Scope is a record of visible observations, not a home inspection or a certified report. If a situation calls for a licensed engineer, inspector or other professional, engage one.</p>

      <h2 id="hazards">Does not identify mold, asbestos, lead or other hazards</h2>
      <p>Scope cannot detect or identify mold, asbestos, lead paint, radon, contaminated water, pests or any other hazardous material or condition — from photos, audio or otherwise. A user may <em>note</em> a suspected condition (for example, “staining that may be moisture-related”), and Scope will record that observation as stated. Confirming or ruling out a hazard requires appropriate testing by qualified professionals.</p>

      <h2 id="ai">AI may be wrong — every item is reviewed by you</h2>
      <ul>
        <li>Speech recognition can mishear words, numbers and units, especially with background noise or trade jargon.</li>
        <li>Automatic separation into work items can split, merge or misplace items, or assign the wrong trade or area.</li>
        <li>Suggested photo descriptions may misread what is in the image.</li>
      </ul>
      <p>Scope is built so that AI does not invent conditions, dimensions or defects, and so that every generated item links to its source. But it can still be wrong, which is why every item is reviewed by the user before it appears in an issued document. Review is not optional.</p>

      <h2 id="measurements">Measurements are as entered or spoken</h2>
      <p>Scope does not measure anything itself. Quantities are exactly what a user typed or said; spoken values described as approximate are marked as approximate, and values that were not stated are left blank and flagged. Area and volume helpers calculate from the dimensions you provide. Verify measurements before ordering materials or committing to a price.</p>

      <h2 id="pricing">Pricing is arithmetic, not advice</h2>
      <p>When you use pricing, Scope multiplies and totals the unit prices, markups and tax rates you enter, using exact decimal arithmetic. It does not know local material or labor costs, and it does not recommend prices. Unpriced and unmeasured items are excluded from totals and called out.</p>

      <h2 id="acknowledgments">Acknowledgments are records of review, not signatures</h2>
      <p>When a customer acknowledges a shared document, Scope records who, when and which revision. That is evidence that the document was reviewed. It is not a legally certified electronic signature and does not by itself create a contract or approval of work.</p>

      <h2 id="photos">Photos & captions</h2>
      <p>Photos show what the camera captured at that moment and angle; they can miss conditions out of frame or hidden behind finishes. Original images are preserved unchanged; annotations and captions are separate layers and represent the user&apos;s or AI&apos;s interpretation, clearly labelled.</p>

      <h2 id="offline">Offline limits</h2>
      <ul>
        <li>Offline, you can record and take photos; drafts are stored on the device until they upload.</li>
        <li>Transcription with a server-side provider, extraction, PDF generation and sharing need a connection.</li>
        <li>Browser speech recognition may not work offline, depending on the browser.</li>
        <li>If the device is lost, reset, or the browser clears site storage before upload, offline drafts can be lost. Upload when you can.</li>
        <li>Device storage is finite; very long recordings or large numbers of photos may not fit.</li>
      </ul>

      <h2 id="scope">What Scope isn&apos;t</h2>
      <p>Scope is not a CRM, scheduling or dispatch system, invoicing or payment tool, accounting system, or project-management suite. It focuses on documentation and exports your data (CSV, PDF) so you can use it with whatever else you run. More questions: <Link href="/faq">FAQ</Link>.</p>
    </LegalPage>
  );
}
