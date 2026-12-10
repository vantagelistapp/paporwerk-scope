import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildCustomerPayload, buildInvoicePayload, buildInvoiceVoidPayload, buildPaymentPayload, buildPaymentVoidPayload, MappingError, qboDisplayName, qboJson, qboMoney, qboQty, qboQuote, qboRequestId, totalsDiffer, usableItems,
  type InvoiceSource,
} from "@/server/integrations/quickbooks/mapping";
import { buildGoogleEvent, googleEventId, isValidGoogleEventId, localRfc3339, reminderOverride, shouldExist } from "@/server/integrations/google/mapping";

const inv: InvoiceSource = {
  number: "INV-0007",
  issueDate: "2026-12-10",
  dueDate: "2026-12-25",
  currency: "USD",
  notes: "Thanks for your business.",
  title: "Progress billing #2",
  projectName: "Kessler kitchen",
  subtotal: "1234.5000",
  taxTotal: "101.8463",
  total: "1336.35",
  lines: [
    { description: "Cabinet install", detail: "Upper + lower", quantity: "12.5000", unit: "lf", unitPrice: "98.7600", amount: "1234.5000", taxable: true, taxAmount: "101.8500" },
    { description: "Less previously invoiced", detail: null, quantity: "1.0000", unit: null, unitPrice: "-0.1000", amount: "-0.1000", taxable: false, taxAmount: "0" },
  ],
};
const opts = { customerId: "58", itemId: "21", taxMode: "send_total" as const, companyCountry: "US" };

describe("QBO number formatting", () => {
  it("writes decimal strings as exact JSON numbers (no float drift)", () => {
    expect(qboJson({ a: qboMoney("1234.5"), b: qboMoney("0.1"), c: qboMoney("-0.105"), d: qboQty("12.5000"), e: qboQty("0.0000"), f: qboQty("98.76") })).toBe('{"a":1234.50,"b":0.10,"c":-0.11,"d":12.5,"e":0,"f":98.76}');
    expect(qboJson({ big: qboMoney("99999999999.99") })).toBe('{"big":99999999999.99}');
    expect(JSON.parse(qboJson({ n: qboMoney("0.30") })).n).toBe(0.3);
  });
  it("escapes query literals", () => {
    expect(qboQuote("O'Brien \\ Sons")).toBe("'O\\'Brien \\\\ Sons'");
  });
});

describe("QBO customer payload", () => {
  it("maps name, company, email, phone and address; strips colons", () => {
    const p = buildCustomerPayload({ name: "Pat: Kessler", company: "Kessler LLC", email: " pat@example.com ", phone: "555-0100", addressLine1: "14 Oak Lane", city: "Springfield", region: "IL", postalCode: "62704" });
    expect(p).toEqual({
      DisplayName: "Pat - Kessler",
      CompanyName: "Kessler LLC",
      PrimaryEmailAddr: { Address: "pat@example.com" },
      PrimaryPhone: { FreeFormNumber: "555-0100" },
      BillAddr: { Line1: "14 Oak Lane", City: "Springfield", CountrySubDivisionCode: "IL", PostalCode: "62704" },
    });
    expect(buildCustomerPayload({ name: "X", email: "not-an-email" })).toEqual({ DisplayName: "X" });
    expect(qboDisplayName("Pat Kessler", "ab12cd")).toBe("Pat Kessler (ab12cd)");
  });
});

describe("QBO invoice payload", () => {
  it("builds lines with exact amounts, item, Qty/UnitPrice, tax codes and the tax total", () => {
    const body = buildInvoicePayload(inv, opts);
    const json = qboJson(body);
    expect(json).toContain('"Amount":1234.50');
    expect(json).toContain('"Qty":12.5');
    expect(json).toContain('"UnitPrice":98.76');
    expect(json).toContain('"Amount":-0.10');
    expect(json).toContain('"UnitPrice":-0.1');
    expect(json).toContain('"TxnTaxDetail":{"TotalTax":101.85}');
    const parsed = JSON.parse(json);
    expect(parsed.DocNumber).toBe("INV-0007");
    expect(parsed.TxnDate).toBe("2026-12-10");
    expect(parsed.DueDate).toBe("2026-12-25");
    expect(parsed.CustomerRef).toEqual({ value: "58" });
    expect(parsed.Line[0].SalesItemLineDetail).toEqual({ ItemRef: { value: "21" }, Qty: 12.5, UnitPrice: 98.76, TaxCodeRef: { value: "TAX" } });
    expect(parsed.Line[1].SalesItemLineDetail.TaxCodeRef).toEqual({ value: "NON" });
    expect(parsed.Line[0].Description).toBe("Cabinet install — Upper + lower (lf)");
    expect(parsed.CustomerMemo.value).toContain("Progress billing #2");
    expect(parsed.PrivateNote).toContain("Kessler kitchen");
  });
  it("lets QuickBooks calculate tax in qbo_calculates mode", () => {
    expect(JSON.parse(qboJson(buildInvoicePayload(inv, { ...opts, taxMode: "qbo_calculates" }))).TxnTaxDetail).toBeUndefined();
  });
  it("refuses taxed invoices for non-US editions, currency mismatches and empty invoices", () => {
    expect(() => buildInvoicePayload(inv, { ...opts, companyCountry: "CA" })).toThrow(MappingError);
    const untaxed = { ...inv, taxTotal: "0", lines: inv.lines.map((l) => ({ ...l, taxable: false, taxAmount: "0" })) };
    expect(JSON.parse(qboJson(buildInvoicePayload(untaxed, { ...opts, companyCountry: "CA" }))).Line[0].SalesItemLineDetail.TaxCodeRef).toBeUndefined();
    expect(() => buildInvoicePayload(inv, { ...opts, homeCurrency: "CAD" })).toThrow(/Multi-currency/);
    expect(() => buildInvoicePayload({ ...inv, lines: [] }, opts)).toThrow(/no lines/);
  });
  it("detects total differences", () => {
    expect(totalsDiffer("1336.35", 1336.35)).toBe(false);
    expect(totalsDiffer("1336.35", 1340.12)).toBe(true);
    expect(totalsDiffer("1336.35", undefined)).toBe(false);
  });
});

describe("QBO payment + void payloads", () => {
  it("applies the payment to the invoice", () => {
    const p = buildPaymentPayload({ amount: "500.0000", receivedOn: "2026-12-11", method: "check", reference: "Check #4417", note: null, invoiceNumber: "INV-0007" }, { customerId: "58", invoiceExternalId: "130" });
    expect(qboJson(p)).toContain('"TotalAmt":500.00');
    expect(JSON.parse(qboJson(p))).toMatchObject({ CustomerRef: { value: "58" }, TxnDate: "2026-12-11", PaymentRefNum: "Check #4417", Line: [{ Amount: 500, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] }] });
    expect(() => buildPaymentPayload({ amount: "0", receivedOn: "2026-12-11", method: "cash", reference: null, note: null, invoiceNumber: "X" }, { customerId: "1", invoiceExternalId: "2" })).toThrow(MappingError);
  });
  it("voids with Id + SyncToken", () => {
    expect(buildInvoiceVoidPayload("130", "3")).toEqual({ Id: "130", SyncToken: "3" });
    expect(buildPaymentVoidPayload("140", "0")).toEqual({ Id: "140", SyncToken: "0", sparse: true });
  });
  it("request ids are deterministic and ≤ 50 chars", () => {
    const h = (s: string) => createHash("sha256").update(s).digest("hex");
    const a = qboRequestId(["invoice-create", "id", "hash"], h);
    expect(a).toBe(qboRequestId(["invoice-create", "id", "hash"], h));
    expect(a).not.toBe(qboRequestId(["invoice-create", "id", "other"], h));
    expect(a.length).toBeLessThanOrEqual(50);
  });
  it("lists only active services / non-inventory items", () => {
    const items = usableItems({ QueryResponse: { Item: [{ Id: "1", Name: "Services", Type: "Service", IncomeAccountRef: { name: "Services" } }, { Id: "2", Name: "Pump", Type: "Inventory" }, { Id: "3", Name: "Old", Type: "Service", Active: false }, { Id: "4", Name: "Materials", Type: "NonInventory" }] } });
    expect(items.map((i) => i.id)).toEqual(["4", "1"]);
    expect(items[1].incomeAccount).toBe("Services");
  });
});

describe("Google Calendar event payload", () => {
  const base = { id: "3f2a1c4e-0b6d-4e8f-9a1b-2c3d4e5f6a7b", title: "Site visit · Kessler", notes: "Gate code 4417", location: "14 Oak Lane", allDay: false, status: "scheduled", reminderMinutes: 60, projectName: "Kessler kitchen" };
  it("timed events carry local time with the zone's offset (DST-aware) and the IANA zone", () => {
    // 15:00Z in December = 09:00 in Chicago (UTC−6); in July 14:00Z = 09:00 (UTC−5).
    const winter = buildGoogleEvent({ ...base, startsAt: new Date("2026-12-10T15:00:00Z"), endsAt: new Date("2026-12-10T16:30:00Z") }, { timeZone: "America/Chicago", appUrl: "https://scope.test" });
    expect(winter.start).toEqual({ dateTime: "2026-12-10T09:00:00-06:00", timeZone: "America/Chicago" });
    expect(winter.end).toEqual({ dateTime: "2026-12-10T10:30:00-06:00", timeZone: "America/Chicago" });
    expect(localRfc3339(new Date("2026-07-10T14:00:00Z"), "America/Chicago")).toBe("2026-07-10T09:00:00-05:00");
    expect(localRfc3339(new Date("2026-07-10T14:00:00Z"), "Asia/Kolkata")).toBe("2026-07-10T19:30:00+05:30");
    expect(new Date(winter.start.dateTime!).toISOString()).toBe("2026-12-10T15:00:00.000Z");
    expect(winter.reminders).toEqual({ useDefault: false, overrides: [{ method: "popup", minutes: 60 }] });
    expect(winter.description).toContain("https://scope.test/app/schedule/3f2a1c4e-0b6d-4e8f-9a1b-2c3d4e5f6a7b");
    expect(winter.location).toBe("14 Oak Lane");
  });
  it("all-day events use dates in the company zone with an exclusive end", () => {
    // Two-day job in Chicago: local midnight Dec 10 → local midnight Dec 12.
    const e = buildGoogleEvent({ ...base, allDay: true, startsAt: new Date("2026-12-10T06:00:00Z"), endsAt: new Date("2026-12-12T06:00:00Z"), reminderMinutes: 1440 }, { timeZone: "America/Chicago", appUrl: "https://scope.test" });
    expect(e.start).toEqual({ date: "2026-12-10" });
    expect(e.end).toEqual({ date: "2026-12-12" });
    expect(e.reminders.overrides).toEqual([{ method: "popup", minutes: 1020 }]); // 7:00 the day before
    expect(reminderOverride({ allDay: true, reminderMinutes: 60 })).toBeNull(); // would be after the start
    expect(reminderOverride({ allDay: false, reminderMinutes: null })).toBeNull();
  });
  it("cancelled events are removed; completed ones are labelled; ids are valid base32hex", () => {
    expect(shouldExist({ status: "cancelled" })).toBe(false);
    expect(shouldExist({ status: "completed" })).toBe(true);
    const done = buildGoogleEvent({ ...base, status: "completed", startsAt: new Date(), endsAt: new Date() }, { timeZone: "UTC", appUrl: "https://x" });
    expect(done.summary).toBe("Completed: Site visit · Kessler");
    const id = googleEventId(base.id);
    expect(id).toBe("3f2a1c4e0b6d4e8f9a1b2c3d4e5f6a7b");
    expect(isValidGoogleEventId(id)).toBe(true);
  });
});
