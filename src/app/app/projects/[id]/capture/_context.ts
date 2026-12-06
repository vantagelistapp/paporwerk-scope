import "server-only";

/** Modes where captures belong to a walkthrough session (the hub starts one automatically). */
export const WALKTHROUGH_MODES = new Set(["walkthrough", "condition_report"]);

/**
 * Walkthrough for a capture sub-screen (dictate / measure / item): the one in the URL if it
 * belongs to this project, else — for walkthrough modes — the latest open one. Never starts one.
 */
export function pickWalkthrough(walkthroughs: { id: string; status: string }[], param: string | string[] | undefined, mode: string): string | null {
  const w = typeof param === "string" ? param : undefined;
  if (w && w !== "none") return walkthroughs.some((x) => x.id === w) ? w : null;
  if (w === "none" || !WALKTHROUGH_MODES.has(mode)) return null;
  return walkthroughs.find((x) => x.status === "in_progress")?.id ?? null;
}
