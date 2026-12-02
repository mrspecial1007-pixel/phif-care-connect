import { normalizeActiveIngredient } from "./medication-normalize";
import { normalizeSupplierUnit, supplierInvoiceForm, supplierInvoiceUnit } from "./phif-supplier-quick-cost.helpers";
import { supplierPriceVersion, supplierSavedCost, validateSupplierBasis } from "./phif-supplier-price-basis.helpers";

export type SupplierImportPrice = {
  row: number; page: number; name: string; strength: string;
  amountOriginal: string; basisQuantityOriginal: string; displayedRoundedUnitCost?: string;
  form?: string | null; unit?: string | null; listedInvoiceCount?: number;
};
export type SupplierImportItem = {
  id: string; phif_invoice_id: string; pharmacy_id: string; source_classification: string;
  brand?: string | null; active_ingredient?: string | null; strength?: string | null;
  quantity: string | number | null; metadata?: any; phif_financial_fields?: any;
  invoice_number?: string | null; dispensing_date?: string | null;
};

const nameKey = (value: unknown) => normalizeActiveIngredient(String(value ?? "")).replace(/\s*([()])\s*/g, "$1");
const strengthKey = (value: unknown) => String(value ?? "").normalize("NFKC").toUpperCase().replace(/\s+/g, "");
const formKey = (value: unknown) => normalizeSupplierUnit(value) ?? String(value ?? "").trim().toLowerCase();

export function supplierImportPriceCandidates(prices: SupplierImportPrice[], item: SupplierImportItem) {
  const strength = strengthKey(item.strength);
  const names = new Set([nameKey(item.brand), nameKey(item.active_ingredient)].filter(Boolean));
  return prices.filter(price => names.has(nameKey(price.name)) && strength && strength === strengthKey(price.strength));
}

export function supplierImportStrengthConfirmed(value: unknown) {
  return /[0-9](?:MG|MCG|IU|%)$/.test(strengthKey(value));
}

function decimal(value: unknown) {
  const text = String(value ?? "");
  if (!/^\d+(?:\.\d{1,8})?$/.test(text)) throw new Error("قيمة رقمية غير صالحة في المصدر");
  const [whole, fraction = ""] = text.split(".");
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
}

/** Arithmetic scenario only. It is NOT an approved cost unless both units are documented. */
export function supplierImportArithmetic(quantity: unknown, price: SupplierImportPrice) {
  const q = decimal(quantity), amount = decimal(price.amountOriginal), count = decimal(price.basisQuantityOriginal);
  if (q.numerator <= 0n || count.numerator <= 0n || !/^\d+$/.test(price.basisQuantityOriginal)) throw new Error("الكمية أو مقام السعر غير صالح");
  if (Number(price.amountOriginal) > 1_000_000 || Number(price.basisQuantityOriginal) > 10000) throw new Error("السعر أو مقامه يتجاوز الحد المسموح");
  const numerator = q.numerator * amount.numerator * count.denominator * 1000n;
  const denominator = q.denominator * amount.denominator * count.numerator;
  const millimes = (numerator * 2n + denominator) / (denominator * 2n);
  if (millimes > 1_000_000_000n) throw new Error("تكلفة البند تتجاوز الحد المسموح");
  return Number(millimes) / 1000;
}

export function previewSupplierImport(prices: SupplierImportPrice[], items: SupplierImportItem[], scope: { pharmacyId: string; sourceSha256: string }) {
  if (!/^[a-f0-9]{64}$/.test(scope.sourceSha256)) throw new Error("بصمة ملف المصدر غير صالحة");
  if (items.some(item => item.pharmacy_id !== scope.pharmacyId || item.source_classification !== "phif-supplier")) throw new Error("بيانات خارج نطاق الصيدلية أو PHIF Supplier");
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error("بنود مكررة في لقطة المعاينة");
  if (new Set(prices.map(price => price.row)).size !== prices.length) throw new Error("أرقام صفوف المصدر مكررة");
  const result = items.map(item => {
    const candidates = supplierImportPriceCandidates(prices, item);
    const unit = supplierInvoiceUnit(item);
    const form = supplierInvoiceForm(item);
    const fields = item.phif_financial_fields ?? {};
    const oldRaw = fields.internal_purchase_cost_value ?? fields.internal_purchase_price ?? fields.internalPurchasePrice;
    const hasPreviousCost = oldRaw != null && oldRaw !== "";
    const previousCost = supplierSavedCost(item).total;
    const issues: string[] = [];
    if (!candidates.length) issues.push("NO_PRICE_IN_FILE");
    if (candidates.length > 1) issues.push("AMBIGUOUS_SOURCE_PRICES");
    if (!form) issues.push("INVOICE_FORM_MISSING");
    if (!unit.unit) issues.push(unit.issue === "conflict" ? "INVOICE_UNIT_CONFLICT" : "INVOICE_UNIT_MISSING");
    const price = candidates.length === 1 ? candidates[0] : null;
    let conditionalCost: number | null = null;
    let validatedCost: number | null = null;
    let alreadyImported = false;
    const importKey = price ? `${scope.sourceSha256}:${price.row}:${item.id}` : null;
    if (price) {
      if (!price.form) issues.push("PRICE_FORM_MISSING");
      if (!normalizeSupplierUnit(price.unit)) issues.push("PRICE_UNIT_MISSING");
      if (price.form && form && formKey(price.form) !== formKey(form)) issues.push("DOSAGE_FORM_MISMATCH");
      if (price.unit && unit.unit && normalizeSupplierUnit(price.unit) !== unit.unit) issues.push("QUANTITY_UNIT_MISMATCH");
      // Preserve incomplete source strengths, but do not certify them for saving.
      if (!supplierImportStrengthConfirmed(item.strength)) issues.push("STRENGTH_UNIT_UNCONFIRMED");
      try { conditionalCost = supplierImportArithmetic(item.quantity, price); }
      catch { issues.push("INVALID_PRICE_OR_QUANTITY"); }
      if (!issues.length) {
        try {
          validatedCost = validateSupplierBasis(item, { amount: Number(price.amountOriginal), count: Number(price.basisQuantityOriginal), unit: price.unit! });
          if (validatedCost !== conditionalCost) { validatedCost = null; issues.push("COST_ROUNDING_CONFLICT"); }
        } catch { issues.push("COST_VALIDATION_FAILED"); }
      }
      alreadyImported = validatedCost != null && fields.internal_purchase_import?.key === importKey && previousCost === validatedCost;
    }
    const costChanged = previousCost != null && conditionalCost != null ? Math.abs(previousCost - conditionalCost) > 0.0000001 : null;
    const status = !price ? candidates.length ? "ambiguous" : "unmatched"
      : issues.length ? "needs_review" : alreadyImported ? "already_imported" : hasPreviousCost ? "existing_cost_approval_required" : "ready";
    return { itemId: item.id, invoiceId: item.phif_invoice_id, invoiceNumber: item.invoice_number ?? null, date: item.dispensing_date ?? null,
      brand: item.brand ?? null, ingredient: item.active_ingredient ?? null, strength: item.strength ?? null, quantity: item.quantity,
      sourceRow: price?.row ?? null, sourcePage: price?.page ?? null, candidateRows: candidates.map(row => row.row),
      amountOriginal: price?.amountOriginal ?? null, basisQuantityOriginal: price?.basisQuantityOriginal ?? null,
      invoiceUnit: unit.unit, invoiceForm: form, priceUnit: price?.unit ?? null, priceForm: price?.form ?? null,
      hasPreviousCost, previousCost, previousCostMode: fields.internal_purchase_cost_mode ?? (hasPreviousCost ? "unit_price" : null),
      previousInput: oldRaw ?? null, previousUpdatedAt: fields.internal_purchase_price_updated_at ?? null,
      conditionalCost, validatedCost, conditionalDifference: previousCost != null && conditionalCost != null ? Math.round((conditionalCost - previousCost) * 1000) / 1000 : null,
      costChanged, status, issues, importKey, expectedVersion: supplierPriceVersion(item),
    };
  });
  return { sourceSha256: scope.sourceSha256, pharmacyId: scope.pharmacyId, mode: "preview_only" as const,
    summary: { totalItems: result.length, sourcePrices: prices.length, invoices: new Set(result.map(row => row.invoiceId)).size,
      nameStrengthCandidates: result.filter(row => row.sourceRow != null).length,
      unmatched: result.filter(row => row.status === "unmatched").length, ambiguous: result.filter(row => row.status === "ambiguous").length,
      ready: result.filter(row => row.status === "ready").length, alreadyImported: result.filter(row => row.status === "already_imported").length,
      existingCostApprovalRequired: result.filter(row => row.status === "existing_cost_approval_required").length,
      needsReview: result.filter(row => row.status === "needs_review").length,
      hasPreviousCost: result.filter(row => row.hasPreviousCost).length,
      previousCostUnverified: result.filter(row => row.hasPreviousCost && row.previousCost == null).length,
      conditionalCostDiffers: result.filter(row => row.hasPreviousCost && row.costChanged === true).length,
      conditionalCostSame: result.filter(row => row.hasPreviousCost && row.costChanged === false).length,
      issues: Object.fromEntries([...new Set(result.flatMap(row => row.issues))].map(issue => [issue, result.filter(row => row.issues.includes(issue)).length])),
    }, items: result };
}
