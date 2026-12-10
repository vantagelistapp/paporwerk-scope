import { describe, expect, it } from "vitest";
import {
  allocate,
  balanceOf,
  basisTotals,
  canTransition,
  checkOverContract,
  customLine,
  daysOverdue,
  depositLines,
  displayStatus,
  fromCents,
  fullContractLines,
  invoiceTotals,
  isOverdue,
  itemizeEstimate,
  paymentProblem,
  progressLines,
  selectedSourceLines,
  statusAfterPayments,
  toCents,
  NOTHING_BILLED,
  type ContractBasis,
} from "@/lib/invoicing/math";
import { addDaysIso, dueDateFor, fmtIsoDate, termsLabel } from "@/lib/invoicing/terms";
import { formatMoney, type DecInput } from "@/lib/calc/decimal";

const fmt = (v: DecInput) => formatMoney(v);

/** $450.00 + 10 % tax ($45.00) base contract, + one approved $100 + $10 tax change order = $605.00. */
function basis(): ContractBasis {
  const base = { sourceType: "contract" as const, sourceId: "b1", description: "Contract", detail: null, quantity: null, unit: null, amount: "450.00", tax: "45.00" };
  const co = { sourceType: "change_order" as const, sourceId: "co1", description: "CO-001 — Extra outlet", detail: null, quantity: null, unit: null, amount: "100.00", tax: "10.00" };
  return {
    source: "baseline", label: "Scope of Work Rev 1", documentId: "d", revisionId: "r", revisionCode: "Rev 1", currency: "USD", base,
    items: [
      { ...base, sourceType: "baseline_item", sourceId: "i1", description: "Patch drywall", amount: "200.00", tax: "20.00" },
      { ...base, sourceType: "baseline_item", sourceId: "i2", description: "Outlets", amount: "150.00", tax: "15.00" },
      { ...base, sourceType: "baseline_item", sourceId: "i3", description: "Paint", amount: "100.00", tax: "10.00" },
    ],
    changeOrders: [co],
    ...basisTotals(base, [co]),
  };
}

describe("allocate", () => {
  it("splits to the cent and always sums exactly", () => {
    expect(allocate("100", ["1", "1", "1"])).toEqual(["33.34", "33.33", "33.33"]);
    const parts = allocate("10.01", ["3", "3", "3", "1"]);
    expect(parts.reduce((a, x) => a + Math.round(Number(x) * 100), 0)).toBe(1001);
    expect(allocate("5", ["0", "0"])).toEqual(["5.00", "0.00"]);
    expect(allocate("-3.01", ["1", "2"])).toEqual(["-1.00", "-2.01"]);
  });
});

describe("lines and totals (decimal-exact)", () => {
  it("custom lines: qty × price rounded half-up, tax on taxable lines only", () => {
    const a = customLine({ description: "Haul away", quantity: "3", unitPrice: "33.335", taxable: true }, "8.25");
    expect(a.amount).toBe("100.01");
    expect(a.taxAmount).toBe("8.25");
    const b = customLine({ description: "Permit", quantity: "1", unitPrice: "0.1", taxable: false }, "8.25");
    expect(b.taxAmount).toBe("0.00");
    // 0.1 + 0.2 style float traps never appear
    const t = invoiceTotals([{ amount: "0.10", taxAmount: "0" }, { amount: "0.20", taxAmount: "0" }]);
    expect(t.total).toBe("0.30");
  });
  it("rejects negative quantities", () => {
    expect(() => customLine({ description: "x", quantity: "-1", unitPrice: "5", taxable: false }, "0")).toThrow();
  });
  it("basis totals include approved change orders", () => {
    expect(basis().total).toBe("605.00");
    expect(basis().amount).toBe("550.00");
    expect(basis().tax).toBe("55.00");
  });
});

describe("deposit / progress / full", () => {
  it("percent deposit bills that share of the contract total with its proportional tax", () => {
    const [l] = depositLines(basis(), { percent: "30" }, fmt);
    expect(invoiceTotals([l]).total).toBe("181.50"); // 30 % of 605
    expect(l.amount).toBe("165.00");
    expect(l.taxAmount).toBe("16.50");
    expect(l.description).toContain("30%");
  });
  it("fixed deposit works without a contract (untaxed) and refuses zero", () => {
    const [l] = depositLines(null, { amount: "500" }, fmt);
    expect(l).toMatchObject({ amount: "500.00", taxAmount: "0.00" });
    expect(() => depositLines(null, { percent: "10" }, fmt)).toThrow(/approved contract/);
    expect(() => depositLines(basis(), { amount: "0" }, fmt)).toThrow();
  });
  it("progress bills percent complete less everything already invoiced", () => {
    const billed = { amount: "165.00", tax: "16.50", total: "181.50", numbers: ["INV-0001"] };
    const lines = progressLines(basis(), "50", billed, fmt);
    expect(invoiceTotals(lines).total).toBe("121.00"); // 302.50 − 181.50
    expect(lines[1]).toMatchObject({ kind: "previous", amount: "-165.00", taxAmount: "-16.50", detail: "INV-0001" });
    expect(() => progressLines(basis(), "25", billed, fmt)).toThrow(/already invoiced/);
    expect(() => progressLines(basis(), "120", NOTHING_BILLED, fmt)).toThrow();
  });
  it("final invoice + earlier invoices add up to the contract to the cent", () => {
    const b = basis();
    const dep = invoiceTotals(depositLines(b, { percent: "33.33" }, fmt));
    const billed = { amount: dep.subtotal, tax: dep.tax, total: dep.total, numbers: ["INV-0001"] };
    const fin = invoiceTotals(fullContractLines(b, billed));
    expect((Number(dep.total) * 100 + Number(fin.total) * 100) / 100).toBeCloseTo(605, 10);
    expect(fullContractLines(b, NOTHING_BILLED)).toHaveLength(2); // base + CO, no "previous" line
  });
  it("selected lines bill each source in full", () => {
    const b = basis();
    const lines = selectedSourceLines([b.items[0], b.changeOrders[0]]);
    expect(lines.map((l) => l.kind)).toEqual(["item", "change_order"]);
    expect(invoiceTotals(lines).total).toBe("330.00");
  });
  it("itemizes an accepted estimate exactly", () => {
    const items = itemizeEstimate("rev", [
      { ref: "1.1", description: "A", location: null, quantity: "1", unitLabel: "ea", total: "100" },
      { ref: "1.2", description: "B", location: "Kitchen", quantity: "2", unitLabel: "ea", total: "200" },
      { ref: "1.3", description: "Zero", location: null, quantity: null, unitLabel: null, total: "0" },
    ], { amount: "300.00", tax: "24.75" });
    expect(items).toHaveLength(2);
    expect(items.reduce((a, i) => a + Number(i.tax) * 100, 0)).toBe(2475);
    expect(items[1].sourceId).toBe("rev:1.2");
  });
});

describe("over-contract guard", () => {
  it("flags billing beyond the contract and reports by how much", () => {
    expect(checkOverContract("605.00", "500.00", "105.00")).toMatchObject({ over: false, overBy: "0.00" });
    expect(checkOverContract("605.00", "500.00", "105.01")).toMatchObject({ over: true, overBy: "0.01", billedIncludingThis: "605.01" });
    expect(checkOverContract(null, "9999", "1")).toMatchObject({ over: false, contractTotal: null });
  });
});

describe("payments, balance and status", () => {
  it("derives status from payments", () => {
    expect(statusAfterPayments("sent", "100.00", "0")).toBe("sent");
    expect(statusAfterPayments("sent", "100.00", "40.00")).toBe("partially_paid");
    expect(statusAfterPayments("partially_paid", "100.00", "100.00")).toBe("paid");
    expect(statusAfterPayments("paid", "100.00", "0")).toBe("sent");
    expect(statusAfterPayments("draft", "100.00", "0")).toBe("draft");
    expect(statusAfterPayments("void", "100.00", "100")).toBe("void");
    expect(balanceOf("100.00", "33.33")).toBe("66.67");
  });
  it("a payment must be positive, 2 dp at most, and within the balance", () => {
    expect(paymentProblem("0", "10", fmt)).toMatch(/greater than zero/);
    expect(paymentProblem("1.001", "10", fmt)).toMatch(/2 decimal/);
    expect(paymentProblem("10.01", "10.00", fmt)).toMatch(/more than the balance/);
    expect(paymentProblem("5", "0", fmt)).toMatch(/no balance/);
    expect(paymentProblem("10.00", "10.00", fmt)).toBeNull();
  });
  it("overdue is derived: open invoices past their due date", () => {
    expect(isOverdue("sent", "2026-12-01", "2026-12-10")).toBe(true);
    expect(isOverdue("partially_paid", "2026-12-10", "2026-12-10")).toBe(false);
    expect(isOverdue("paid", "2026-01-01", "2026-12-10")).toBe(false);
    expect(isOverdue("draft", "2026-01-01", "2026-12-10")).toBe(false);
    expect(displayStatus("sent", "2026-12-01", "2026-12-10")).toBe("overdue");
    expect(displayStatus("bogus", "2026-12-01", "2026-12-10")).toBe("draft");
    expect(daysOverdue("2026-12-01", "2026-12-10")).toBe(9);
  });
  it("manual transitions", () => {
    expect(canTransition("draft", "sent", { paid: "0", lineCount: 0, total: "0" })).toMatch(/at least one line/);
    expect(canTransition("draft", "sent", { paid: "0", lineCount: 1, total: "0" })).toMatch(/more than zero/);
    expect(canTransition("draft", "sent", { paid: "0", lineCount: 1, total: "1" })).toBeNull();
    expect(canTransition("sent", "void", { paid: "5", lineCount: 1, total: "10" })).toMatch(/Remove the recorded payments/);
    expect(canTransition("sent", "draft", { paid: "5", lineCount: 1, total: "10" })).toMatch(/Remove the recorded payments/);
    expect(canTransition("void", "sent", { paid: "0", lineCount: 1, total: "10" })).toMatch(/void/);
  });
  it("cents conversion is exact", () => {
    expect(toCents("1234.56")).toBe(123456);
    expect(toCents("0.29")).toBe(29);
    expect(() => toCents("1.234")).toThrow();
    expect(fromCents(123456)).toBe("1234.56");
  });
});

describe("terms", () => {
  it("due dates from terms, across month and year ends", () => {
    expect(dueDateFor("2026-12-20", "net_15")).toBe("2027-01-04");
    expect(dueDateFor("2026-02-15", "net_30")).toBe("2026-03-17");
    expect(dueDateFor("2026-02-15", "due_on_receipt")).toBe("2026-02-15");
    expect(addDaysIso("2028-02-28", 1)).toBe("2028-02-29");
    expect(termsLabel("net_30")).toBe("Net 30");
    expect(fmtIsoDate("2026-12-10")).toBe("Dec 10, 2026");
    expect(fmtIsoDate("nope")).toBe("—");
  });
});
