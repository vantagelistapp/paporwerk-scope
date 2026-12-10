import { describe, it, expect } from "vitest";
import { PERMISSIONS, permissionsFor, roleCan, type Permission } from "@/lib/permissions";
import { ROLES, ROLE_META, ROLE_RANK } from "@/lib/contracts/domain";
import { asCapture, assertCan, can, canEdit, effectiveRole, isProjectRestricted, type OrgContext } from "@/server/context";
import { withoutPricing, type ClientItem } from "@/components/pricing/types";
import { safeNext } from "@/server/auth/redirect";

const ctx = (role: OrgContext["role"]): OrgContext => ({ orgId: "o", userId: "u", role, plan: "business" });

describe("permission matrix", () => {
  it("estimates & invoices: field techs never; viewers read only; estimators bill; admins remove payments + manage online payments", () => {
    const inv: Permission[] = ["invoices.view", "invoices.edit", "payments.record", "payments.remove", "payments.manage"];
    for (const p of inv) expect(roleCan("field_tech", p), p).toBe(false);
    expect(inv.filter((p) => roleCan("viewer", p))).toEqual(["invoices.view"]);
    expect(inv.filter((p) => roleCan("member", p))).toEqual(["invoices.view", "invoices.edit", "payments.record"]);
    for (const r of ["owner", "admin"] as const) for (const p of inv) expect(roleCan(r, p), `${r} ${p}`).toBe(true);
  });

  it("ranks field tech between viewer and estimator so assertRole(member) stays closed to them", () => {
    expect(ROLE_RANK.viewer).toBeLessThan(ROLE_RANK.field_tech);
    expect(ROLE_RANK.field_tech).toBeLessThan(ROLE_RANK.member);
    expect(ROLE_RANK.member).toBeLessThan(ROLE_RANK.admin);
    expect(ROLE_RANK.admin).toBeLessThan(ROLE_RANK.owner);
    for (const r of ROLES) expect(ROLE_META[r].label).toBeTruthy();
    expect(ROLE_META.member.label).toBe("Estimator");
    expect(ROLE_META.field_tech.label).toBe("Field tech");
  });

  it("field tech: capture + punch, no money, no documents, no sending/approving, assigned projects only", () => {
    const yes: Permission[] = ["capture", "punch.update", "notes.edit", "scope.view", "activity.view", "team.view"];
    const no: Permission[] = [
      "pricing.view", "pricing.edit", "documents.view", "documents.send", "documents.approve", "changeOrders.view", "changeOrders.send",
      "changeOrders.approveInternal", "projects.viewAll", "projects.create", "projects.assignCrew", "scope.edit", "punch.delete", "customers.view",
      "templates.view", "exports.project", "exports.org", "team.manage", "org.view", "billing.manage",
    ];
    for (const p of yes) expect(roleCan("field_tech", p), p).toBe(true);
    for (const p of no) expect(roleCan("field_tech", p), p).toBe(false);
  });

  it("estimator prices, sends documents and change orders but doesn't manage the team or approve COs internally", () => {
    for (const p of ["pricing.view", "pricing.edit", "documents.send", "documents.approve", "changeOrders.send", "projects.assignCrew", "capture"] as Permission[])
      expect(roleCan("member", p), p).toBe(true);
    for (const p of ["team.manage", "changeOrders.approveInternal", "billing.manage", "exports.org"] as Permission[]) expect(roleCan("member", p), p).toBe(false);
  });

  it("viewer reads everything (incl. prices) and changes nothing", () => {
    expect(roleCan("viewer", "pricing.view")).toBe(true);
    expect(roleCan("viewer", "projects.viewAll")).toBe(true);
    for (const p of ["capture", "punch.update", "pricing.edit", "documents.send", "scope.edit", "projects.create"] as Permission[]) expect(roleCan("viewer", p), p).toBe(false);
  });

  it("admins do everything except grant ownership; owners do everything", () => {
    expect(permissionsFor("owner")).toEqual(Object.keys(PERMISSIONS));
    expect(permissionsFor("admin")).toEqual(Object.keys(PERMISSIONS).filter((p) => p !== "team.grantOwner"));
    expect(roleCan(null, "scope.view")).toBe(false);
    expect(roleCan("bogus", "scope.view")).toBe(false);
  });
});

describe("capture elevation", () => {
  it("elevates only field techs, keeps their real role for can() and project scoping", () => {
    const t = asCapture(ctx("field_tech"));
    expect(t.role).toBe("member");
    expect(effectiveRole(t)).toBe("field_tech");
    expect(can(t, "pricing.view")).toBe(false);
    expect(canEdit(t)).toBe(false);
    expect(isProjectRestricted(t)).toBe(true);
    expect(() => assertCan(t, "documents.send")).toThrow(/permission/);
    // idempotent, and never re-elevates an already elevated context
    expect(asCapture(t)).toBe(t);
  });
  it("leaves every other role unchanged (viewers stay read-only)", () => {
    for (const r of ["owner", "admin", "member", "viewer"] as const) {
      const c = ctx(r);
      expect(asCapture(c)).toBe(c);
      expect(isProjectRestricted(c)).toBe(false);
    }
  });
});

describe("pricing redaction + invite redirects", () => {
  it("withoutPricing blanks every money field", () => {
    const item = { id: "i", areaId: null, locationLabel: null, trade: "paint", proposedAction: "Paint", status: "draft", changeOrderId: null, needsReview: false,
      pricingEnabled: true, quantity: "10", unit: "sf", quantityStatus: "confirmed", quantityNote: "", materialUnitCost: "2.5", laborUnitCost: "3", laborHours: "1",
      laborRate: "60", equipmentCost: "5", wastePct: "10", markupPct: "20", taxable: true, isCredit: false } satisfies ClientItem;
    const r = withoutPricing(item);
    expect(r.quantity).toBe("10");
    for (const k of ["materialUnitCost", "laborUnitCost", "laborHours", "laborRate", "equipmentCost", "wastePct", "markupPct"] as const) expect(r[k]).toBe("");
    expect(r.pricingEnabled).toBe(false);
  });
  it("safeNext allows invite links but nothing else outside /app", () => {
    const tok = "a".repeat(43);
    expect(safeNext(`/invite/${tok}`)).toBe(`/invite/${tok}`);
    expect(safeNext("/invite/short")).toBe("/app");
    expect(safeNext(`/invite/${tok}/../../evil`)).toBe("/app");
    expect(safeNext(`//evil.com/invite/${tok}`)).toBe("/app");
  });
});
