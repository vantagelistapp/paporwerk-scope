/** Human-readable labels for audit events in the project activity feed. */
type Meta = Record<string, unknown> | null | undefined;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

const KNOWN: Record<string, (m: Meta) => string> = {
  "project.create": () => "Created the project",
  "project.update": (m) => {
    const f = Array.isArray(m?.fields) ? (m!.fields as string[]) : [];
    if (f.includes("status")) return "Updated the project status";
    return f.length ? `Updated project ${f.map((x) => FIELD[x] ?? x).join(", ")}` : "Updated the project";
  },
  "area.create": (m) => `Added area ${q(m?.name)}`,
  "area.rename": (m) => `Renamed area ${q(m?.from)} to ${q(m?.name)}`,
  "area.delete": (m) => `Deleted area ${q(m?.name)}`,
  "area.reorder": () => "Reordered areas",
  "walkthrough.start": () => "Started a walkthrough",
  "project.crew": () => "Updated the crew",
  "walkthrough.complete": (m) => (str(m?.title) ? `Completed walkthrough ${q(m?.title)}` : "Completed a walkthrough"),
};
const FIELD: Record<string, string> = { name: "name", description: "description", status: "status", organizeBy: "organization", propertyId: "property", customerId: "customer", mode: "mode" };
const q = (v: unknown) => (str(v) ? `“${v}”` : "");

const ENTITY: Record<string, string> = {
  scope_item: "scope item", scope_items: "scope items", photo: "photo", recording: "voice recording", transcript: "transcript",
  observation: "observation", measurement: "measurement", estimate: "estimate", punch_item: "punch item", change_order: "change order",
  document: "document", revision: "document revision", document_revision: "document revision", share_link: "share link",
  annotation: "photo markup", extraction: "scope extraction", walkthrough: "walkthrough", area: "area", project: "project",
};
const VERB: Record<string, string> = {
  create: "Added", add: "Added", update: "Updated", edit: "Edited", delete: "Deleted", remove: "Removed", upload: "Uploaded",
  approve: "Approved", confirm: "Confirmed", reject: "Rejected", generate: "Generated", revise: "Revised", share: "Shared",
  revoke: "Revoked", issue: "Issued", acknowledge: "Acknowledged", complete: "Completed", reopen: "Reopened", run: "Ran",
  extract: "Ran extraction for", transcribe: "Transcribed", annotate: "Marked up", reorder: "Reordered", restore: "Restored",
  void: "Voided", duplicate: "Duplicated", import: "Imported", export: "Exported", merge: "Merged", split: "Split",
};

export function activityLabel(action: string, metadata: Meta): string {
  const k = KNOWN[action];
  if (k) return k(metadata);
  const [entity, verb] = action.split(".");
  const noun = ENTITY[entity] ?? entity.replace(/_/g, " ");
  const v = verb ? VERB[verb] ?? cap(verb.replace(/_/g, " ")) : "Changed";
  return `${v} ${noun}`.trim();
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
