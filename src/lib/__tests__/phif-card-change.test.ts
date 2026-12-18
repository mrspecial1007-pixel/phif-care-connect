import { describe, expect, it, vi } from "vitest";
import { suggestCardChanges, type CardPatient, type CardInvoice } from "../phif-card-change.helpers";
import { readCardPages } from "../phif-card-change.server";

const patient: CardPatient = { id: "p", patient_name: "أحمد علي", insurance_card_number: "0001", is_archived: false, review_status: "ok" };
const invoice: CardInvoice = { id: "i", beneficiary_name: "احمد علي", insurance_card_number: "0002", dispensing_date: "2026-12-01", patient_id: null, review_status: "pending" };
describe("card-change candidates never link by name", () => {
  it("groups every invoice, preserves leading zeroes and uses existing Arabic normalization", () => {
    const invoices = [invoice, { ...invoice, id: "i2", beneficiary_name: "أَحمد   علي" }];
    const before = structuredClone(invoices);
    const [result] = suggestCardChanges([patient], invoices, new Set(["0001"]));
    expect(result.card).toBe("0002"); expect(result.invoices).toHaveLength(2);
    expect(result.patient.id).toBe("p"); expect(invoices).toEqual(before);
  });
  it.each([
    { patients: [], invoices: [invoice] },
    { patients: [patient, { ...patient, id: "p2" }], invoices: [invoice] },
    { patients: [patient], invoices: [invoice, { ...invoice, id: "i2", beneficiary_name: "شخص آخر" }] },
    { patients: [patient], invoices: [invoice, { ...invoice, id: "i2", beneficiary_name: null }] },
    { patients: [{ ...patient, is_archived: true }], invoices: [invoice] },
    { patients: [{ ...patient, review_status: "needs_review" }], invoices: [invoice] },
    { patients: [patient], invoices: [invoice, { ...invoice, id: "i2", insurance_card_number: "0003" }] },
    { patients: [patient], invoices: [invoice, { ...invoice, id: "i2", patient_id: "other" }] },
  ])("leaves absent, ambiguous and conflicting identities in review: %#", ({ patients, invoices }) => {
    expect(suggestCardChanges(patients, invoices, new Set())).toEqual([]);
  });
  it("never proposes an owned historical or current card", () => {
    expect(suggestCardChanges([patient], [invoice], new Set(["0002"]))).toEqual([]);
  });
  it("exhausts small API page caps and fails closed on duplicate pages or errors", async () => {
    const rows = Array.from({ length: 503 }, (_, id) => ({ id: String(id) }));
    const range = vi.fn((offset: number) => Promise.resolve({ data: rows.slice(offset, offset + 37) }));
    expect(await readCardPages(() => ({ order: () => ({ range }) }))).toEqual(rows);
    expect(range).toHaveBeenLastCalledWith(503, 1002);
    await expect(readCardPages(() => ({ order: () => ({ range: () => ({ error: {} }) }) }))).rejects.toThrow();
    await expect(readCardPages(() => ({ order: () => ({ range: () => ({ data: [{ id: "same" }] }) }) }))).rejects.toThrow();
  });
});
