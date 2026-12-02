import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { previewSupplierImport, supplierImportArithmetic, type SupplierImportPrice, type SupplierImportItem } from "../phif-supplier-import-preview.helpers";

const hash = "a".repeat(64);
const scope = { pharmacyId: "tiryaq", sourceSha256: hash };
const price: SupplierImportPrice = { row: 1, page: 4, name: "SITAGLIPTIN + METFORMIN", strength: "50/1000MG",
  amountOriginal: "90.000", basisQuantityOriginal: "60", displayedRoundedUnitCost: "1.500" };
const item: SupplierImportItem = { id: "item-a", phif_invoice_id: "invoice-a", pharmacy_id: "tiryaq", source_classification: "phif-supplier",
  active_ingredient: "SITAGLIPTIN + METFORMIN", brand: "SITAGLIPTIN + METFORMIN", strength: "50/1000MG", quantity: "30",
  metadata: {}, phif_financial_fields: { total_amount: 273.560 } };
const documented = { ...price, unit: "TAB", form: "TABLETS" };
const documentedItem = { ...item, metadata: { quantity_unit: "TABS", dosage_form: "TAB" } };

describe("read-only PHIF Supplier PDF import preview", () => {
  it("uses original price and denominator, never the rounded cost column", () => {
    expect([28,30,56,60].map(q => supplierImportArithmetic(q, price))).toEqual([42,45,84,90]);
    const recurring = { ...price, amountOriginal: "18.000", basisQuantityOriginal: "28", displayedRoundedUnitCost: "0.643" };
    expect(supplierImportArithmetic(56, recurring)).toBe(36);
    expect(supplierImportArithmetic(28, { ...price, amountOriginal: "20.000", basisQuantityOriginal: "30", displayedRoundedUnitCost: "0.667" })).toBe(18.667);
    expect(supplierImportArithmetic("1.5", { ...price, amountOriginal: "0.001", basisQuantityOriginal: "1" })).toBe(0.002);
  });

  it("classifies the real empty-metadata pattern as a candidate, not an approved cost", () => {
    const result = previewSupplierImport([price], [item], scope);
    expect(result.summary.nameStrengthCandidates).toBe(1);
    expect(result.summary.ready).toBe(0);
    expect(result.items[0]).toMatchObject({ status: "needs_review", conditionalCost: 45, validatedCost: null });
    expect(result.items[0].issues).toEqual(expect.arrayContaining(["INVOICE_FORM_MISSING", "INVOICE_UNIT_MISSING", "PRICE_FORM_MISSING", "PRICE_UNIT_MISSING"]));
  });

  it("certifies a price only with compatible documented form and quantity units", () => {
    const result = previewSupplierImport([documented], [documentedItem], scope);
    expect(result.summary.ready).toBe(1);
    expect(result.items[0].validatedCost).toBe(45);
    expect(result.items[0].issues).toEqual([]);
  });

  it("does not merge different full strengths, compounds, names or dosage forms", () => {
    for (const variant of [{ strength: "50MG" }, { strength: "50/500MG" }, { brand: "Other", active_ingredient: "Other" }]) {
      expect(previewSupplierImport([documented], [{ ...documentedItem, ...variant }], scope).summary.unmatched).toBe(1);
    }
    const capsules = { ...documentedItem, metadata: { quantity_unit: "CAP", dosage_form: "CAPS" } };
    expect(previewSupplierImport([documented], [capsules], scope).items[0].issues).toContain("DOSAGE_FORM_MISMATCH");
    expect(previewSupplierImport([documented], [capsules], scope).summary.ready).toBe(0);
  });

  it("does not convert strips, boxes, pens or inhaler quantities without evidence", () => {
    const strips = { ...documentedItem, metadata: { quantity_unit: "STRIP", dosage_form: "TAB", package_quantity: 60 } };
    expect(previewSupplierImport([documented], [strips], scope).items[0].issues).toContain("QUANTITY_UNIT_MISMATCH");
    const pen = { ...documentedItem, quantity: 1, metadata: { quantity_unit: "PEN", dosage_form: "INJ" } };
    expect(previewSupplierImport([{ ...price, form: "INJ", unit: "PEN", amountOriginal: "65.000", basisQuantityOriginal: "1" }], [pen], scope).items[0].validatedCost).toBe(65);
  });

  it("protects every existing manual cost, including zero and invalid legacy unit costs", () => {
    const priced = { ...documentedItem, phif_financial_fields: { total_amount: 90, internal_purchase_cost_value: 60, internal_purchase_cost_mode: "total_dispensed_cost" } };
    const result = previewSupplierImport([documented], [priced], scope);
    expect(result.items[0]).toMatchObject({ status: "existing_cost_approval_required", previousCost: 60, validatedCost: 45, conditionalDifference: -15 });
    const zero = { ...priced, phif_financial_fields: { ...priced.phif_financial_fields, internal_purchase_cost_value: 0 } };
    expect(previewSupplierImport([documented], [zero], scope).items[0].hasPreviousCost).toBe(true);
    const legacy = { ...documentedItem, phif_financial_fields: { internal_purchase_price: 2 } };
    expect(previewSupplierImport([documented], [legacy], scope).items[0]).toMatchObject({ hasPreviousCost: true, previousCost: null, status: "existing_cost_approval_required" });
  });

  it("does not choose between contradictory source prices or names", () => {
    const result = previewSupplierImport([documented, { ...documented, row: 2, amountOriginal: "120.000" }], [documentedItem], scope);
    expect(result.summary.ambiguous).toBe(1);
    expect(result.items[0].conditionalCost).toBeNull();
  });

  it("leaves malformed strengths and numeric fields for review without fixing source data", () => {
    const malformed = { ...documented, strength: "160MG/25M" };
    expect(previewSupplierImport([malformed], [{ ...documentedItem, strength: malformed.strength }], scope).items[0].issues).toContain("STRENGTH_UNIT_UNCONFIRMED");
    expect(previewSupplierImport([{ ...documented, basisQuantityOriginal: "0" }], [documentedItem], scope).summary.ready).toBe(0);
    expect(() => supplierImportArithmetic(-1, price)).toThrow();
    expect(() => supplierImportArithmetic(30, { ...price, amountOriginal: "NaN" })).toThrow();
  });

  it("freezes exact item IDs, versions and provenance, and recognizes a previously imported decision", () => {
    const first = previewSupplierImport([documented], [documentedItem], scope);
    const key = first.items[0].importKey;
    expect(key).toBe(`${hash}:1:item-a`);
    const imported = { ...documentedItem, phif_financial_fields: { internal_purchase_cost_mode: "total_dispensed_cost", internal_purchase_cost_value: 45, internal_purchase_import: { key } } };
    expect(previewSupplierImport([documented], [imported], scope).summary.alreadyImported).toBe(1);
    const nextInvoice = { ...documentedItem, id: "new-item", phif_invoice_id: "new-invoice" };
    expect(first.items.map(row => row.itemId)).not.toContain(nextInvoice.id);
    expect(previewSupplierImport([documented], [nextInvoice], scope).items[0].importKey).not.toBe(key);
    const changed = previewSupplierImport([documented], [{ ...documentedItem, quantity: 56 }], scope);
    expect(first.items[0].expectedVersion).not.toBe(changed.items[0].expectedVersion);
  });

  it("is read-only, deterministic, pharmacy-scoped and excludes Actual", () => {
    const original = JSON.stringify([price,item]);
    expect(previewSupplierImport([price], [item], scope)).toEqual(previewSupplierImport([price], [item], scope));
    expect(JSON.stringify([price,item])).toBe(original);
    expect(() => previewSupplierImport([price], [{ ...item, pharmacy_id: "andalus" }], scope)).toThrow("نطاق");
    expect(() => previewSupplierImport([price], [{ ...item, source_classification: "actual" }], scope)).toThrow("نطاق");
    expect(() => previewSupplierImport([price], [item,item], scope)).toThrow("مكررة");
    const source = readFileSync("src/lib/phif-supplier-import-preview.helpers.ts", "utf8");
    expect(source).not.toMatch(/\.update\(|\.insert\(|\.upsert\(|\.rpc\(|\.delete\(/);
  });
});
