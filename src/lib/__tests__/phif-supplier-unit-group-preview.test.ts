import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { previewSupplierUnitGroups, type SupplierProductUnitEvidence } from "../phif-supplier-unit-group-preview.helpers";
import type { SupplierImportItem, SupplierImportPrice } from "../phif-supplier-import-preview.helpers";

const hash = "a".repeat(64), scope = { pharmacyId: "tiryaq", sourceSha256: hash };
const price: SupplierImportPrice = { row: 1, page: 4, name: "SITAGLIPTIN + METFORMIN", strength: "50/1000MG", amountOriginal: "90.000", basisQuantityOriginal: "60" };
const item: SupplierImportItem = { id: "a", pharmacy_id: "tiryaq", phif_invoice_id: "invoice-a", source_classification: "phif-supplier", brand: price.name,
  active_ingredient: price.name, strength: price.strength, metadata: {}, phif_financial_fields: { total_amount: 1 }, quantity: 28 };
const proof: SupplierProductUnitEvidence = { ...scope, sourceRow: 1, brand: price.name, ingredient: price.name, strength: price.strength,
  quantityUnit: "TAB", priceUnit: "TAB", form: "TAB", basisAmountOriginal: "90.000", basisQuantityOriginal: "60",
  kind: "explicit_user_confirmation", reference: "Explicit user confirmation for this product only" };

describe("product-level PHIF Supplier unit review", () => {
  it("uses a documented product unit for compatible invoice quantities, without comparing current sale prices", () => {
    const rows = [28,30,56,60,84].map(q => ({ ...item, id: String(q), quantity: q }));
    const result = previewSupplierUnitGroups([price], rows, [proof], scope);
    expect(result.groups[0].unitClass).toBe("confirmed");
    expect(result.summary.ready).toBe(5);
    expect(result.rows.map(row => row.newCost)).toEqual([42,45,84,90,126]);
    expect(rows[0].phif_financial_fields.total_amount).toBe(1);
  });

  it("does not infer invoice units from a medicine name, price denominator, quantity distribution or old purchase-unit numbers", () => {
    const legacy = { ...item, phif_financial_fields: { total_amount: 500, internal_purchase_unit: "30" } };
    const result = previewSupplierUnitGroups([price], [legacy], [], scope);
    expect(result.summary.ready).toBe(0);
    expect(result.groups[0].unitClass).toBe("needs_confirmation");
    expect(result.rows[0].newCost).toBeNull();
  });

  it("freezes every previous price including zero and does not recalculate even an invalid protected quantity", () => {
    const rows = [0,45,99].map(value => ({ ...item, id: String(value), quantity: "not a valid quantity", phif_financial_fields: { internal_purchase_cost_value: value, internal_purchase_cost_mode: "total_dispensed_cost" } }));
    const before = JSON.stringify(rows);
    const result = previewSupplierUnitGroups([price], rows, [proof], scope);
    expect(result.summary.protected).toBe(3);
    expect(result.summary.ready).toBe(0);
    expect(result.summary.projectedCost).toBe(0);
    expect(result.rows.every(row => row.newCost === null && row.status === "protected" && row.expectedVersion === null)).toBe(true);
    expect(result.rows.some(row => row.issues.includes("INVALID_PRICE_OR_QUANTITY"))).toBe(false);
    expect(JSON.stringify(rows)).toBe(before);
  });

  it("does not propagate a product decision to another strength, brand, source file, pharmacy or price basis", () => {
    for (const variant of [{ strength: "50/500MG" }, { brand: "Other brand" }, { ingredient: "Other material" },
      { sourceSha256: "b".repeat(64) }, { pharmacyId: "andalus" }, { basisQuantityOriginal: "30" }]) {
      expect(previewSupplierUnitGroups([price], [item], [{ ...proof, ...variant }], scope).summary.ready).toBe(0);
    }
  });

  it("keeps an explicit differing invoice unit or form out of a documented group, with no guessed box conversion", () => {
    const boxed = { ...item, metadata: { quantity_unit: "BOX", dosage_form: "TAB", package_quantity: 30 } };
    const result = previewSupplierUnitGroups([price], [item, { ...boxed, id: "boxed" }], [proof], scope);
    expect(result.summary.ready).toBe(1);
    expect(result.rows[1].unitClass).toBe("undocumented_conversion");
    expect(result.rows[1].newCost).toBeNull();
    const capsules = { ...item, metadata: { quantity_unit: "CAP", dosage_form: "CAP" } };
    expect(previewSupplierUnitGroups([price], [capsules], [proof], scope).rows[0].issues).toContain("DOSAGE_FORM_CONFLICT");
  });

  it("allows a documented native pen or vial but never applies tablet pricing to them", () => {
    for (const unit of ["PEN", "VIAL"]) {
      const native = { ...price, basisQuantityOriginal: "1", amountOriginal: "65.000" };
      const nativeProof = { ...proof, quantityUnit: unit, priceUnit: unit, form: "INJ", basisQuantityOriginal: "1", basisAmountOriginal: "65.000" };
      expect(previewSupplierUnitGroups([native], [{ ...item, quantity: 2 }], [nativeProof], scope).rows[0].newCost).toBe(130);
    }
  });

  it("retains malformed strength rows and products without a price, separately from unit decisions", () => {
    const malformed = { ...price, strength: "160MG/25M" };
    const result = previewSupplierUnitGroups([malformed], [{ ...item, strength: malformed.strength }, { ...item, id: "no-price", brand: "LEFLUNOMIDE", active_ingredient: "LEFLUNOMIDE", strength: "20MG" }], [], scope);
    expect(result.summary.strengthReview).toBe(1);
    expect(result.summary.withoutPrice).toBe(1);
    expect(result.summary.ready).toBe(0);
  });

  it("rejects conflicting product-level documentation and input scope errors; the preview has no write API", () => {
    const conflicting = { ...proof, quantityUnit: "STRIP", reference: "Another documented interpretation" };
    const result = previewSupplierUnitGroups([price], [item], [proof,conflicting], scope);
    expect(result.summary.ready).toBe(0);
    expect(result.rows[0].issues).toContain("CONFLICTING_PRODUCT_UNIT_EVIDENCE");
    expect(() => previewSupplierUnitGroups([price], [{ ...item, pharmacy_id: "andalus" }], [proof], scope)).toThrow("scope");
    expect(() => previewSupplierUnitGroups([price], [{ ...item, source_classification: "actual-supplier" }], [proof], scope)).toThrow("scope");
    const source = readFileSync("src/lib/phif-supplier-unit-group-preview.helpers.ts", "utf8");
    expect(source).not.toMatch(/\.update\(|\.insert\(|\.upsert\(|\.rpc\(|\.delete\(/);
    expect(source).not.toContain("supplierSavedCost");
  });
});
