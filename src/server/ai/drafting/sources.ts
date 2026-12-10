/**
 * Draft-scope evidence sources + PII minimisation. Pure.
 *
 * A source is one piece of the user's own evidence (voice transcript, typed note, project notes,
 * photo caption, photo description). Every drafted item must cite a verbatim quote from exactly one
 * source; that citation becomes the item's evidence link (TraceRef).
 *
 * PII: customer contact details are masked BEFORE any text leaves the server. Masks keep the exact
 * length of what they replace, so character offsets into the masked text are also offsets into the
 * original — evidence spans and stored quotes still come from the user's original words.
 */

export type DraftSourceKind = "voice_note" | "typed_note" | "project_notes" | "photo_caption" | "photo_description";

export interface DraftSource {
  /** Short id used in prompts: S1, S2, ... */
  id: string;
  kind: DraftSourceKind;
  /** transcriptId | projectId | photoId */
  refId: string;
  /** Area the capture was made in (assumed location when none is stated). */
  areaName: string | null;
  /** Original text (what the user said / typed / confirmed). Stored quotes come from here. */
  text: string;
  /** Text actually sent to a model: `text` with contact details masked (same length). */
  safeText: string;
  /** true when the text itself is an unconfirmed AI suggestion (e.g. a suggested photo description). */
  aiDerived: boolean;
}

export const SOURCE_KIND_LABELS: Record<DraftSourceKind, string> = {
  voice_note: "voice note",
  typed_note: "typed note",
  project_notes: "project notes",
  photo_caption: "photo caption",
  photo_description: "photo description",
};

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// 7+ digit phone-like runs, allowing separators: (555) 123-4567, +1 555 123 4567, 555.123.4567
const PHONE_RE = /(?:\+?\d[\s().-]*){7,}\d/g;

function mask(len: number) {
  const tag = "[redacted]";
  return len >= tag.length ? tag + "_".repeat(len - tag.length) : "*".repeat(len);
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Masks emails, phone numbers and any known contact strings (customer name, company, email,
 * phone, street address). Output has the same length as the input.
 */
export function redactPii(text: string, knownContacts: (string | null | undefined)[] = []): string {
  let out = text.replace(EMAIL_RE, (m) => mask(m.length)).replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= 7 ? mask(m.length) : m));
  const known = [...new Set(knownContacts.map((k) => (k ?? "").trim()).filter((k) => k.length >= 3))].sort((a, b) => b.length - a.length);
  for (const k of known) out = out.replace(new RegExp(`\\b${escapeRe(k)}\\b`, "gi"), (m) => mask(m.length));
  return out;
}

export function makeSource(n: number, s: Omit<DraftSource, "id" | "safeText">, knownContacts: (string | null | undefined)[]): DraftSource {
  return { ...s, id: `S${n}`, safeText: redactPii(s.text, knownContacts) };
}

/**
 * Batch size in characters of notes. Sized so the estimated output for a full batch (incl. adaptive
 * thinking, see estimateDraftOutputTokens) stays well under DRAFT_MAX_TOKENS: 12K chars ≈ 12K output
 * tokens estimated vs a 32K cap, so big walkthroughs don't come back truncated (max_tokens).
 */
export const DRAFT_CHUNK_CHARS = 12_000;

/** Splits sources into batches of at most `maxChars` text so a big walkthrough becomes several calls. */
export function chunkSources(sources: DraftSource[], maxChars = DRAFT_CHUNK_CHARS): DraftSource[][] {
  const out: DraftSource[][] = [];
  let cur: DraftSource[] = [];
  let size = 0;
  for (const s of sources) {
    if (cur.length && size + s.safeText.length > maxChars) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += s.safeText.length;
  }
  if (cur.length) out.push(cur);
  return out;
}
