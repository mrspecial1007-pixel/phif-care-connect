import { normalizeActiveIngredient } from "./medication-normalize";
import { normalizeSupplierUnit, supplierInvoiceForm, supplierInvoiceUnit } from "./phif-supplier-quick-cost.helpers";
import { supplierBasisCost, supplierPriceVersion } from "./phif-supplier-price-basis.helpers";
import { supplierImportArithmetic, supplierImportPriceCandidates, supplierImportStrengthConfirmed, type SupplierImportItem, type SupplierImportPrice } from "./phif-supplier-import-preview.helpers";

export type SupplierProductUnitEvidence = {
  pharmacyId: string; sourceSha256: string; sourceRow: number;
  brand: string; ingredient: string; strength: string;
  quantityUnit: string; priceUnit: string; form: string;
  basisAmountOriginal: string; basisQuantityOriginal: string;
  kind: "saved_explicit_confirmation" | "explicit_user_confirmation" | "phif_documented_product_units";
  reference: string;
};

const name = (value: unknown) => normalizeActiveIngredient(String(value ?? "")).replace(/\s*([()])\s*/g, "$1");
const strength = (value: unknown) => String(value ?? "").toUpperCase().replace(/\s+/g, "");
const form = (value: unknown) => normalizeSupplierUnit(value) ?? String(value ?? "").trim().toLowerCase();
const protectedCost = (item: SupplierImportItem) => ["internal_purchase_cost_value", "internal_purchase_price", "internalPurchasePrice"]
  .some(key => item.phif_financial_fields?.[key] != null && item.phif_financial_fields[key] !== "");

export function previewSupplierUnitGroups(prices: SupplierImportPrice[], items: SupplierImportItem[], evidence: SupplierProductUnitEvidence[], scope: { pharmacyId: string; sourceSha256: string }) {
  if (!/^[a-f0-9]{64}$/.test(scope.sourceSha256) || items.some(item => item.pharmacy_id !== scope.pharmacyId || item.source_classification !== "phif-supplier")) throw new Error("Invalid preview scope");
  if (new Set(items.map(item => item.id)).size !== items.length || new Set(prices.map(price => price.row)).size !== prices.length) throw new Error("Duplicate preview identities");
  const rows = items.map(item => {
    const candidates = supplierImportPriceCandidates(prices, item);
    const price = candidates.length === 1 ? candidates[0] : null;
    const recorded = supplierInvoiceUnit(item), recordedForm = supplierInvoiceForm(item);
    const proofs = price ? evidence.filter(proof => proof.pharmacyId === scope.pharmacyId && proof.sourceSha256 === scope.sourceSha256
      && proof.sourceRow === price.row && name(proof.brand) === name(item.brand) && name(proof.ingredient) === name(item.active_ingredient)
      && strength(proof.strength) === strength(item.strength) && proof.reference.trim()
      && Number(proof.basisAmountOriginal) === Number(price.amountOriginal) && Number(proof.basisQuantityOriginal) === Number(price.basisQuantityOriginal)
      && normalizeSupplierUnit(proof.quantityUnit) && normalizeSupplierUnit(proof.priceUnit) && proof.form) : [];
    const decisions = new Set(proofs.map(proof => JSON.stringify([normalizeSupplierUnit(proof.quantityUnit), normalizeSupplierUnit(proof.priceUnit), form(proof.form)])));
    const proof = decisions.size === 1 ? proofs[0] : null;
    const quantityUnit = recorded.unit || (proof ? normalizeSupplierUnit(proof.quantityUnit) : null);
    const priceUnit = normalizeSupplierUnit(price?.unit) || (proof ? normalizeSupplierUnit(proof.priceUnit) : null);
    const issues: string[] = [];
    if (!price) issues.push(candidates.length > 1 ? "AMBIGUOUS_SOURCE_PRICE" : "NO_PRICE_IN_FILE");
    if (decisions.size > 1) issues.push("CONFLICTING_PRODUCT_UNIT_EVIDENCE");
    if (recorded.issue === "conflict" || recorded.issue === "unknown") issues.push("INVOICE_UNIT_CONFLICT");
    if (proof && recorded.unit && recorded.unit !== normalizeSupplierUnit(proof.quantityUnit)) issues.push("EXPLICIT_UNIT_OVERRIDES_GROUP_EVIDENCE");
    if ((price?.form && proof && form(price.form) !== form(proof.form)) || (recordedForm && proof && form(recordedForm) !== form(proof.form))) issues.push("DOSAGE_FORM_CONFLICT");
    if (!quantityUnit || !priceUnit || !(recordedForm || proof?.form) || !(price?.form || proof?.form)) issues.push("PRODUCT_UNIT_CONFIRMATION_REQUIRED");
    if (quantityUnit && priceUnit && quantityUnit !== priceUnit) issues.push("UNDOCUMENTED_CONVERSION");
    const unitClass = issues.some(issue => issue === "UNDOCUMENTED_CONVERSION") ? "undocumented_conversion"
      : issues.length ? "needs_confirmation" : "confirmed";
    const hasProtectedCost = protectedCost(item);
    let newCost: number | null = null;
    // Never reprice, compare or even calculate a hypothetical cost for protected rows.
    if (!hasProtectedCost && price && unitClass === "confirmed" && supplierImportStrengthConfirmed(item.strength)) {
      try {
        const calculated = supplierBasisCost(item.quantity, { amount: Number(price.amountOriginal), count: Number(price.basisQuantityOriginal), unit: quantityUnit! });
        if (calculated === supplierImportArithmetic(item.quantity, price)) newCost = calculated;
        else issues.push("ROUNDING_CONFLICT");
      } catch { issues.push("INVALID_PRICE_OR_QUANTITY"); }
    }
    if (price && !supplierImportStrengthConfirmed(item.strength)) issues.push("STRENGTH_CONFIRMATION_REQUIRED");
    const status = hasProtectedCost ? "protected" : !price ? candidates.length > 1 ? "ambiguous" : "unpriced_in_file"
      : issues.includes("STRENGTH_CONFIRMATION_REQUIRED") ? "strength_review" : newCost != null && !issues.length ? "ready" : "unit_review";
    return { id: item.id, invoiceId: item.phif_invoice_id, invoiceNumber: item.invoice_number, date: item.dispensing_date,
      brand: item.brand, ingredient: item.active_ingredient, strength: item.strength, quantity: item.quantity,
      sourceRow: price?.row ?? null, sourcePage: price?.page ?? null, unitClass, quantityUnit, priceUnit,
      form: recordedForm || proof?.form || null, proof: proof ? { kind: proof.kind, reference: proof.reference } : null,
      status, issues, protected: hasProtectedCost, newCost,
      previousInput: hasProtectedCost ? item.phif_financial_fields?.internal_purchase_cost_value ?? item.phif_financial_fields?.internal_purchase_price ?? item.phif_financial_fields?.internalPurchasePrice : null,
      previousMode: hasProtectedCost ? item.phif_financial_fields?.internal_purchase_cost_mode ?? "legacy" : null,
      expectedVersion: hasProtectedCost ? null : supplierPriceVersion(item),
    };
  });
  const groups = prices.map(price => {
    const members = rows.filter(row => row.sourceRow === price.row);
    const unitClass = members.length && members.every(row => row.unitClass === "confirmed") ? "confirmed"
      : members.some(row => row.unitClass === "undocumented_conversion") ? "undocumented_conversion" : "needs_confirmation";
    return { sourceRow: price.row, page: price.page, name: price.name, strength: price.strength,
      amountOriginal: price.amountOriginal, basisQuantityOriginal: price.basisQuantityOriginal,
      items: members.length, unitClass, quantityUnits: [...new Set(members.map(row => row.quantityUnit).filter(Boolean))],
      priceUnits: [...new Set(members.map(row => row.priceUnit).filter(Boolean))], forms: [...new Set(members.map(row => row.form).filter(Boolean))],
      quantities: [...new Set(members.map(row => String(row.quantity)))].sort((a,b) => Number(a) - Number(b)),
      protected: members.filter(row => row.protected).length, ready: members.filter(row => row.status === "ready").length,
      issues: [...new Set(members.flatMap(row => row.issues))], evidence: [...new Set(members.map(row => row.proof?.reference).filter(Boolean))] };
  });
  return { mode: "preview_only" as const, sourceSha256: scope.sourceSha256, pharmacyId: scope.pharmacyId, groups, rows,
    summary: { totalItems: rows.length, sourceGroups: groups.length,
      classes: Object.fromEntries(["confirmed", "needs_confirmation", "undocumented_conversion"].map(category => {
        const selected = groups.filter(group => group.unitClass === category);
        return [category, { groups: selected.length, items: selected.reduce((sum, group) => sum + group.items, 0), protected: selected.reduce((sum, group) => sum + group.protected, 0) }];
      })), protected: rows.filter(row => row.protected).length, ready: rows.filter(row => row.status === "ready").length,
      excluded: rows.filter(row => row.status !== "ready").length,
      withoutPrice: rows.filter(row => row.status === "unpriced_in_file").length,
      unitReview: rows.filter(row => row.status === "unit_review").length,
      strengthReview: rows.filter(row => row.issues.includes("STRENGTH_CONFIRMATION_REQUIRED")).length,
      unprotectedStrengthReview: rows.filter(row => row.issues.includes("STRENGTH_CONFIRMATION_REQUIRED") && !row.protected).length,
      projectedCost: Math.round(rows.reduce((sum, row) => sum + (row.status === "ready" ? row.newCost! : 0), 0) * 1000) / 1000,
    } };
}
