import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { PricingWorkspace, type PricingActions } from "@/components/pricing/pricing-workspace";
import { ChangeOrderEditor, type CoActions } from "@/components/change-orders/change-order-editor";
import { PunchList, type PunchActions } from "@/components/punch/punch-list";
import type { ClientItem } from "@/components/pricing/types";

const item = (o: Partial<ClientItem> = {}): ClientItem => ({
  id: "i1", areaId: "a1", locationLabel: "Kitchen", trade: "painting", proposedAction: "Paint walls", status: "draft", changeOrderId: null, needsReview: false,
  pricingEnabled: true, quantity: "120", unit: "sf", quantityStatus: "confirmed", quantityNote: "", materialUnitCost: "2.35", laborUnitCost: "1.5", laborHours: "", laborRate: "",
  equipmentCost: "", wastePct: "", markupPct: "", taxable: true, isCredit: false, ...o,
});
const noop = (async () => ({ ok: true, data: null })) as never;
const proxy = <T extends object>() => new Proxy({}, { get: () => noop }) as T;

describe("lane H UI smoke render", () => {
  it("renders the pricing workspace with live totals", () => {
    const html = renderToString(
      createElement(PricingWorkspace, {
        projectId: "p", currency: "USD", canEdit: true, actions: proxy<PricingActions>(), scopeHref: "/s", documentsHref: "/d",
        initialEstimate: { taxRatePct: "10", defaultMarkupPct: "0", defaultWastePct: "0", discountType: "none", discountValue: "", taxBasis: "taxable_items", validDays: "30", notes: "" },
        initialItems: [item(), item({ id: "i2", quantity: "", pricingEnabled: true, quantityStatus: "missing", areaId: null })],
        areas: [{ id: "a1", name: "Kitchen" }], initialMeasurements: [],
      }),
    );
    expect(html).toContain("Pricing is optional");
    expect(html).toContain("$508.20"); // 120×2.35 + 120×1.5 = 462.00 + 10% tax 46.20
    expect(html).toContain("Quantity missing");
  });
  it("renders the change order editor and punch list", () => {
    const meta = (change: "add" | "remove" | "modify", extra: Record<string, string | null> = {}) => ({ change, sourceItemId: null, baselineQuantity: null, newQuantity: null, ...extra });
    const co = renderToString(
      createElement(ChangeOrderEditor, {
        co: { id: "c", number: 2, title: "Subfloor", reason: "hidden_condition", reasonDetail: null, description: null, scheduleImpactDays: 2, status: "draft" },
        signoff: { id: "c", number: 2, status: "draft", approvalMethod: null, approvalNote: null, approvedAt: null, approvedTotal: null, voidReason: null, voidedAt: null, sentAt: null },
        initialLines: [
          { ...item({ id: "l1", changeOrderId: "c" }), meta: meta("add") },
          { ...item({ id: "l2", changeOrderId: "c", isCredit: true, quantity: "10" }), meta: meta("modify", { sourceItemId: "b1", baselineQuantity: "30", newQuantity: "20" }) },
        ],
        settings: { taxRatePct: "0" }, currency: "USD", areas: [], baseItems: [], fieldItems: [], projectPhotos: [], initialLinks: {}, acks: [], signatures: [], history: [],
        baseline: null, canEdit: true, canApproveInternal: true, signaturesEnabled: true, signerDefaults: { signerName: "Pat", signerEmail: "", signerPhone: "" }, orgName: "Org",
        actions: proxy<CoActions>(), documentHref: null,
      }),
    );
    expect(co).toContain("CO-002");
    expect(co).toContain("Send for client signature");
    expect(co).toContain("Qty change");
    const pl = renderToString(
      createElement(PunchList, {
        projectId: "p", areas: [], scopeItems: [], projectPhotos: [], canEdit: true, actions: proxy<PunchActions>(),
        initialItems: [{ id: "x", title: "Fix door", description: "", areaId: null, areaName: null, trade: null, priority: "high", status: "open", assignee: "", dueDate: "", completedAt: null, photoCount: 0, scopeItemId: null }],
      }),
    );
    expect(pl).toContain("0</span> of <span");
    expect(pl).toContain("Fix door");
  });
});
