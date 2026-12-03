import { actualUnit, type ActualUnit } from "./actual-units.helpers";

export const REPORT_BOX_REASONS: Record<string, string> = {
  missing_dispensing_unit: "وحدة الكمية الأصلية غير موثقة",
  conflicting_dispensing_unit: "وحدات الكمية الأصلية متعارضة",
  missing_box_size: "حجم عبوة Actual غير موثق",
  missing_supplier_box_size: "حجم علبة PHIF Supplier غير محدد أو متعارض",
  conflicting_package: "بيانات العبوة متعارضة",
  invalid_package: "بيانات العبوة غير صالحة",
  package_unit_mismatch: "وحدة محتوى العبوة غير مؤكدة أو مختلفة",
  incompatible_box_sizes: "أحجام العلب أو وحداتها غير متوافقة للجمع",
  undocumented_conversion: "تحويل وحدة الكمية إلى علب غير موثق",
  invalid_quantity: "الكمية الأصلية غير صالحة",
  identity_review: "هوية تحتاج مراجعة",
};

function count(values: unknown[]) {
  const present = values.filter(v => v != null && v !== "");
  const numbers = present.map(Number);
  const valid = present.every(v => typeof v === "number" || typeof v === "string")
    && numbers.every(n => Number.isSafeInteger(n) && n > 0);
  return {
    value: numbers.length && valid
      && new Set(numbers).size === 1 ? numbers[0] : null,
    issue: !valid ? "invalid_package"
      : new Set(numbers).size > 1 ? "conflicting_package" : null,
  };
}

/** Reuses the engine's stock link, never a new name match or a Supplier box setting. */
export function actualReportPackages(stocks: any[], pharmacyId?: string) {
  const byId = new Map<string, any[]>();
  for (const stock of stocks) {
    if (stock.is_current === false || (pharmacyId && stock.pharmacy_id && stock.pharmacy_id !== pharmacyId)
      || stock.source_stock_id == null) continue;
    const id = String(stock.source_stock_id);
    const group = byId.get(id) || [];
    group.push(stock);
    byId.set(id, group);
  }
  return (item: any, financial: any, baseUnit: ActualUnit | null, dispensingUnit?: ActualUnit | null) => {
    const linked = financial.matched_stock_id == null ? [] : byId.get(String(financial.matched_stock_id)) || [];
    const companies = [...new Set(linked.map(s => s.company_name).filter((v): v is string => typeof v === "string" && Boolean(v.trim())).map(v => v.trim()))];
    const packages = count([
      item.metadata?.package_quantity, item.metadata?.packageQuantity,
      ...linked.map(s => s.package_quantity),
    ]);
    const strips = count([
      item.metadata?.strips_quantity, item.metadata?.stripsQuantity,
      ...linked.map(s => s.strips_quantity),
    ]);
    const incompatibleUnit = linked.some(s => s.package_quantity != null && s.package_quantity !== ""
      && (!baseUnit || actualUnit(s.dosage_unit) !== baseUnit));
    // Native containers are reporting packs, not their IU/dose content. Preserve
    // imported packaging and financial signatures; never convert IU/ml to containers.
    const nativeContainer = ["vial", "pen", "drops", "inhaler"].includes(baseUnit || "")
      && dispensingUnit === baseUnit && linked.length > 0 && packages.value !== null
      && linked.every(s => actualUnit(s.dosage_unit) === baseUnit);
    return {
      company: companies.length === 1 ? companies[0] : null,
      rawSize: packages.value,
      size: packages.issue || incompatibleUnit ? null : nativeContainer ? 1 : packages.value,
      strips: strips.issue ? null : strips.value,
      issue: packages.issue || (incompatibleUnit ? "package_unit_mismatch" : null),
      stripsIssue: strips.issue,
    };
  };
}

export type BoxRow = {
  identity: string; source: string; boxes: number | null; unit: ActualUnit | null;
  boxSize?: number | null; baseUnit?: ActualUnit | null; boxIssue?: string | null;
  rawActualPack?: number | null;
  brand?: string | null; company?: string | null; ingredient?: string; strength?: string; form?: string; units?: number | null;
};

/** Sum independently converted packs; exclude an unresolved identity as a whole. */
export function summarizeReportBoxes(rows: BoxRow[]) {
  const safe = rows.map(r => ({ ...r, boxes: r.boxes != null && Number.isFinite(r.boxes) && r.boxes >= 0 ? r.boxes : null }));
  const identities = new Map<string, typeof safe>();
  for (const row of safe) {
    const group = identities.get(row.identity) || [];
    group.push(row); identities.set(row.identity, group);
  }
  const excluded = [...identities.entries()].flatMap(([identity, group]) => {
    const reasons = reportBoxIssues(group);
    return reasons.length ? [{ identity, name: [group[0].ingredient || identity, group[0].strength, group[0].form].filter(Boolean).join(" "), reasons }] : [];
  });
  const excludedIds = new Set(excluded.map(e => e.identity));
  const known = safe.filter(r => !excludedIds.has(r.identity));
  const issues = [...new Set(excluded.flatMap(e => e.reasons))];
  const state = known.length && excluded.length ? "partial" : issues.includes("incompatible_box_sizes") || issues.includes("conflicting_package")
    ? "incompatible" : issues.length ? "unknown" : "complete";
  return { value: known.length || !rows.length ? known.reduce((n, r) => n + r.boxes!, 0) : null,
    state, issues, rows: rows.length, unknown: safe.filter(r => r.boxes == null).length, excluded,
    mixedSizes: [...identities.values()].some(group => new Set(group.filter(r => r.boxSize).map(r => r.boxSize)).size > 1) };
}

export function reportBoxIssues(rows: BoxRow[]): string[] {
  const issues = new Set<string>();
  const identities = new Map<string, BoxRow[]>();
  for (const row of rows) {
    if (row.identity.includes('"unresolved"')) issues.add("identity_review");
    if (row.boxIssue) issues.add(row.boxIssue);
    if (row.boxes == null || !Number.isFinite(row.boxes) || row.boxes < 0) issues.add(row.boxIssue || "undocumented_conversion");
    const group = identities.get(row.identity) || [];
    group.push(row);
    identities.set(row.identity, group);
  }
  for (const group of identities.values()) {
    if (group.length < 2 || group.some(r => r.boxes == null)) continue;
    const known = group.every(r => r.boxSize && r.baseUnit);
    const same = new Set(group.map(r => r.baseUnit)).size === 1;
    // Native, explicitly recorded boxes remain countable on their own source.
    const native = group.every(r => r.unit === "box" && r.boxSize == null)
      && new Set(group.map(r => r.source)).size === 1;
    if (!(known && same) && !native) issues.add("incompatible_box_sizes");
  }
  return [...issues];
}

/** Group only within an identity; never attribute unnamed scientific dispensing to a brand. */
export function reportBoxGroups(rows: BoxRow[]) {
  const groups = new Map<string, BoxRow[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.identity, row.source, (row.brand || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " "), row.company || null, row.boxSize, row.baseUnit]);
    const group = groups.get(key) || []; group.push(row); groups.set(key, group);
  }
  return [...groups.entries()].map(([key, group]) => ({ key, source: group[0].source, brand: group[0].brand || "بدون اسم تجاري",
    company: group[0].company ?? null, boxSize: group[0].boxSize ?? null, baseUnit: group[0].baseUnit ?? null,
    rawActualPacks: [...new Set(group.map(r => r.rawActualPack).filter((n): n is number => n != null))],
    units: group.every(r => r.units != null && Number.isFinite(r.units)) ? group.reduce((n, r) => n + r.units!, 0) : null,
    boxes: summarizeReportBoxes(group).value }));
}

export function reportBoxSourceTotals(rows: BoxRow[]) {
  const total = summarizeReportBoxes(rows);
  const excludedIds = new Set(total.excluded.map(e => e.identity));
  const source = (name: string) => {
    const scoped = rows.filter(r => r.source === name);
    const scopedIds = new Set(scoped.map(r => r.identity));
    const excluded = total.excluded.filter(e => scopedIds.has(e.identity));
    const included = scoped.filter(r => !excludedIds.has(r.identity));
    const result = summarizeReportBoxes(included);
    return { ...result, value: scoped.length && !included.length ? null : result.value,
      excluded, rows: scoped.length, state: excluded.length ? included.length ? "partial" : "unknown" : result.state };
  };
  return { total, sup: source("phif"), act: source("actual") };
}
