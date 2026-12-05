import { describe, it, expect } from "vitest";
import { validateGrounding } from "@/server/ai/rules/grounding";
import { extractRules } from "@/server/ai/rules";
import type { ExtractionResult } from "@/lib/contracts/extraction";

const text = "Kitchen, replace the faucet. Hall bath, replace about 30 square feet of tile.";
const base = (): ExtractionResult => JSON.parse(JSON.stringify(extractRules({ text })));

describe("validateGrounding (LLM output guard)", () => {
  it("passes a grounded rules result through unchanged", () => {
    const r = base();
    const { result, report } = validateGrounding({ text }, r);
    expect(result.items).toHaveLength(r.items.length);
    expect(report.droppedItems).toHaveLength(0);
    expect(report.removedQuantities).toBe(0);
  });
  it("drops items whose quote is not in the transcript", () => {
    const r = base();
    r.items.push({ ...r.items[0], requestedWork: "install a new dishwasher", span: { start: 0, end: 24 } });
    const { result, report } = validateGrounding({ text }, r);
    expect(result.items).toHaveLength(r.items.length - 1);
    expect(report.droppedItems[0].requestedWork).toBe("install a new dishwasher");
  });
  it("repairs a wrong span when the quote exists elsewhere", () => {
    const r = base();
    r.items[0].span = { start: 3, end: 3 + r.items[0].requestedWork.length };
    const { result } = validateGrounding({ text }, r);
    const it0 = result.items[0];
    expect(text.slice(it0.span.start, it0.span.end)).toBe(it0.requestedWork);
  });
  it("removes invented quantities and flags them as missing", () => {
    const r = base();
    const i = r.items.findIndex((x) => /faucet/i.test(x.proposedAction));
    r.items[i].quantity = { value: "2", unit: "ea", status: "confirmed", spokenText: "two faucets" };
    const { result, report } = validateGrounding({ text }, r);
    expect(result.items[i].quantity).toBeNull();
    expect(result.items[i].flags.map((f) => f.code)).toContain("quantity_missing");
    expect(report.removedQuantities).toBe(1);
  });
  it("forces hedged quantities to approximate", () => {
    const r = base();
    const i = r.items.findIndex((x) => /tile/i.test(x.proposedAction));
    expect(r.items[i].quantity?.spokenText).toMatch(/about 30/);
    r.items[i].quantity!.status = "confirmed";
    const { result } = validateGrounding({ text }, r);
    expect(result.items[i].quantity?.status).toBe("approximate");
  });
});
