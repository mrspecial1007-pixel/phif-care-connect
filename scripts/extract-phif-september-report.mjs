import { writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";

const BRIDGE_BASE = process.env.PHIF_BRIDGE_BASE_URL || "http://127.0.0.1:5174";
const BRIDGE_SECRET = process.env.PHIF_BRIDGE_SECRET;
const BRIDGE_SESSION_ID = process.env.PHIF_EXTRACT_SESSION_ID;
const PHARMACY_ID = process.env.PHIF_EXTRACT_PHARMACY_ID || "11111111-1111-1111-1111-111111111111";
const OUT = process.env.PHIF_EXTRACT_OUT || "PHIF_Teryaq_September_2026_Data.xlsx";
const FROM = "2026-09-01";
const TO = "2026-09-30";
const CLOSE_DATE = "2026-09-30";

if (!BRIDGE_SECRET) throw new Error("PHIF_BRIDGE_SECRET is required");
if (!BRIDGE_SESSION_ID) throw new Error("PHIF_EXTRACT_SESSION_ID is required");

const headers = {
  "X-PHIF-Bridge-Secret": BRIDGE_SECRET,
  "X-Pharmacy-Id": PHARMACY_ID,
};

function bridgeUrl(path) {
  return `${BRIDGE_BASE.replace(/\/$/, "")}/api/bridge-sessions/${encodeURIComponent(BRIDGE_SESSION_ID)}${path}`;
}

async function requestJson(path, init = {}) {
  const res = await fetch(bridgeUrl(path), {
    ...init,
    headers: {
      ...headers,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { ok: false, error: "Non-JSON bridge response", status: res.status };
  }
  if (!res.ok || data.ok === false) {
    throw new Error(`Bridge request failed ${path}: HTTP ${res.status} ${data.error || data.message || ""}`);
  }
  return data;
}

function text(value) {
  if (value === undefined || value === null) return "";
  return String(value);
}

function number(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(String(value).replace(/[^\d.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function dateText(value) {
  if (!value) return "";
  const raw = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split("-");
    return `${d}/${m}/${y}`;
  }
  return raw;
}

function itemAmount(item) {
  const fields = item?.phif_financial_fields || item?.financial_fields || {};
  for (const key of ["total_amount", "amount", "total", "price", "value", "net", "gross"]) {
    const n = number(fields[key]);
    if (n !== null) return n;
  }
  return null;
}

function itemKey(item) {
  return [
    item.phif_item_id,
    item.active_ingredient,
    item.brand,
    item.strength,
    item.metadata?.dosage_form || item.metadata?.form || item.metadata?.unit,
    item.source_classification,
  ].map((v) => text(v).trim().toLowerCase()).join("|");
}

function sourceLabel(source) {
  if (source === "phif-supplier" || source === "phif") return "PHIF Supplier";
  if (source === "actual-supplier" || source === "actual") return "Actual Supplier";
  return source || "غير متاح";
}

function addSheet(wb, name, rows) {
  const safeRows = rows.length ? rows : [{ ملاحظة: "لا توجد بيانات متاحة لهذه الورقة ضمن مصادر القراءة الحالية" }];
  const ws = XLSX.utils.json_to_sheet(safeRows, { cellDates: true });
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1:A1");
  ws["!autofilter"] = { ref: XLSX.utils.encode_range(range) };
  ws["!freeze"] = { xSplit: 0, ySplit: 1 };
  ws["!cols"] = Object.keys(safeRows[0] || {}).map((key) => ({ wch: Math.max(14, Math.min(36, key.length + 8)) }));
  XLSX.utils.book_append_sheet(wb, ws, name);
}

function classifyExpiry(expiry) {
  if (!expiry) return "صلاحية غير متاحة";
  const raw = String(expiry).trim();
  let date;
  if (/^\d{4}-\d{2}$/.test(raw)) {
    const [y, m] = raw.split("-").map(Number);
    date = new Date(Date.UTC(y, m, 0));
  } else if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    date = new Date(`${raw.slice(0, 10)}T00:00:00Z`);
  } else {
    return "صيغة صلاحية غير مؤكدة";
  }
  const close = new Date(`${CLOSE_DATE}T00:00:00Z`);
  const plus3 = new Date(Date.UTC(2026, 11, 31));
  const plus6 = new Date(Date.UTC(2027, 2, 31));
  if (date <= close) return "منتهية حتى تاريخ الإقفال";
  if (date <= plus3) return "تنتهي خلال 3 أشهر";
  if (date <= plus6) return "تنتهي بعد 3 وحتى 6 أشهر";
  return "أبعد من 6 أشهر";
}

async function main() {
  const extractedAt = new Date().toISOString();
  const status = await requestJson("/status");
  if (!status.authenticated) throw new Error("PHIF session is not authenticated");

  const historical = await requestJson("/historical-transactions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dateFrom: FROM, dateTo: TO }),
  });
  const transactionRows = historical.rows || [];
  const invoiceKeys = [...new Set(transactionRows.map((row) => row.invoice_key).filter(Boolean))];

  const invoices = [];
  const failedInvoices = [];
  for (const [index, key] of invoiceKeys.entries()) {
    try {
      const detail = await requestJson(`/invoices/${encodeURIComponent(key)}`);
      detail.invoice.invoice_key = detail.invoice.invoice_key || key;
      invoices.push(detail.invoice);
      if ((index + 1) % 25 === 0) {
        process.stderr.write(`Fetched ${index + 1}/${invoiceKeys.length} invoice details\n`);
      }
    } catch (error) {
      failedInvoices.push({ invoice_key: key, error: error.message });
    }
  }

  let stock = null;
  let stockError = null;
  try {
    stock = await requestJson("/stock");
  } catch (error) {
    stockError = error.message;
  }

  const invoiceByKey = new Map(invoices.map((invoice) => [invoice.invoice_key, invoice]));
  const transactionByKey = new Map(transactionRows.map((row) => [row.invoice_key, row]));
  const dispensingDetails = [];
  const drugMap = new Map();
  const cards = new Set();
  const invoiceSet = new Set();
  const cancelledOrExcluded = [];

  for (const invoice of invoices) {
    const tx = transactionByKey.get(invoice.invoice_key) || {};
    const card = text(invoice.insurance_card_number || invoice.card_number || tx.card_number || tx.beneficiary_code);
    if (card) cards.add(card);
    invoiceSet.add(invoice.invoice_key);
    const statusValue = text(invoice.status || tx.status);
    const isCancelled = /cancel|ملغ|rejected/i.test(statusValue);
    if (isCancelled) {
      cancelledOrExcluded.push({ invoice_key: invoice.invoice_key, invoice_number: invoice.invoice_number, status: statusValue });
    }
    for (const item of invoice.items || []) {
      const row = {
        "رقم البطاقة": card,
        "مفتاح الفاتورة": text(invoice.invoice_key),
        "رقم الفاتورة": text(invoice.invoice_number),
        "تاريخ الصرف": dateText(invoice.dispensing_date),
        "وقت الصرف": text(invoice.dispensing_time),
        "حالة العملية": statusValue || "غير متاح",
        "معرف الصنف": text(item.phif_item_id),
        "الاسم التجاري": text(item.brand),
        "المادة الفعالة": text(item.active_ingredient),
        "التركيز": text(item.strength),
        "الشكل/الوحدة": text(item.metadata?.dosage_form || item.metadata?.form || item.metadata?.unit),
        "الكمية": number(item.quantity),
        "وحدة الكمية": text(item.metadata?.quantity_unit || item.metadata?.unit),
        "مصدر الدواء": sourceLabel(item.source_classification),
        "المورد": text(item.supplier),
        "قيمة البند": itemAmount(item),
        "ملاحظات": isCancelled ? "مستبعدة من مؤشرات الصرف الفعلي بسبب حالة إلغاء/رفض" : "",
      };
      dispensingDetails.push(row);
      if (!isCancelled) {
        const key = itemKey(item);
        const agg = drugMap.get(key) || {
          "معرف الصنف": text(item.phif_item_id),
          "الاسم التجاري": text(item.brand),
          "المادة الفعالة": text(item.active_ingredient),
          "التركيز": text(item.strength),
          "الشكل/الوحدة": text(item.metadata?.dosage_form || item.metadata?.form || item.metadata?.unit),
          "مصدر الدواء": sourceLabel(item.source_classification),
          "_invoices": new Set(),
          "_cards": new Set(),
          "إجمالي الكمية المصروفة": 0,
          "المرتجعات": 0,
          "صافي الكمية": 0,
        };
        agg._invoices.add(invoice.invoice_key);
        if (card) agg._cards.add(card);
        const qty = number(item.quantity) || 0;
        agg["إجمالي الكمية المصروفة"] += qty;
        agg["صافي الكمية"] += qty;
        drugMap.set(key, agg);
      }
    }
  }

  const drugMovement = [...drugMap.values()]
    .map((row) => ({
      "معرف الصنف": row["معرف الصنف"],
      "الاسم التجاري": row["الاسم التجاري"],
      "المادة الفعالة": row["المادة الفعالة"],
      "التركيز": row["التركيز"],
      "الشكل/الوحدة": row["الشكل/الوحدة"],
      "مصدر الدواء": row["مصدر الدواء"],
      "عدد عمليات الصرف الفريدة": row._invoices.size,
      "عدد المستفيدين الفريدين": row._cards.size,
      "إجمالي الكمية المصروفة": row["إجمالي الكمية المصروفة"],
      "المرتجعات": row["المرتجعات"],
      "صافي الكمية": row["صافي الكمية"],
    }))
    .sort((a, b) => b["عدد عمليات الصرف الفريدة"] - a["عدد عمليات الصرف الفريدة"]);

  const stockRows = (stock?.rows || []).map((row) => ({
    "معرف الصنف": text(row.source_stock_id || row.item_id || row.id),
    "الاسم التجاري": text(row.brand_name || row.brand || row.trade_name),
    "المادة الفعالة": text(row.active_ingredient || row.generic_name),
    "التركيز": text(row.strength),
    "الشكل/الوحدة": text(row.dosage_unit || row.unit),
    "الرصيد الحالي": number(row.stock_quantity ?? row.quantity),
    "وحدة الرصيد": text(row.source_quantity_unit || row.unit),
    "أشرطة في العلبة": number(row.strips_quantity),
    "وحدات في العلبة": number(row.package_quantity),
    "التشغيلة": text(row.batch_number || row.batch),
    "تاريخ الصلاحية": text(row.expiry_date || row.expiration_date),
    "تصنيف الصلاحية بالنسبة إلى 30/09/2026": classifyExpiry(row.expiry_date || row.expiration_date),
    "المورد": text(row.supplier_name || row.supplier),
    "source_pharmacy_id": text(row.source_pharmacy_id || row.pharmacies_id || row.pharmacy_id),
    "آخر مزامنة/استخراج": text(row.synced_at || extractedAt),
  }));

  const expiryRows = stockRows
    .filter((row) => row["الرصيد الحالي"] > 0 && row["تصنيف الصلاحية بالنسبة إلى 30/09/2026"] !== "أبعد من 6 أشهر")
    .map((row) => ({
      "الصنف": row["الاسم التجاري"],
      "المادة الفعالة": row["المادة الفعالة"],
      "التركيز": row["التركيز"],
      "الكمية": row["الرصيد الحالي"],
      "الوحدة": row["وحدة الرصيد"],
      "الصلاحية": row["تاريخ الصلاحية"],
      "التصنيف": row["تصنيف الصلاحية بالنسبة إلى 30/09/2026"],
      "المورد": row["المورد"],
      "تاريخ إبلاغ المورد/الإرجاع": "غير متاح من endpoint المخزون الحالي",
    }));

  const unavailable = (topic, reason) => [{ "البند": topic, "الحالة": "غير متاح من مصادر القراءة الحالية", "التوضيح": reason }];
  const quality = [
    { "الفحص": "عدد حركات سبتمبر من PHIF", "النتيجة": transactionRows.length, "ملاحظة": "مصدرها /showPharmacyFilterTransactions ثم /PosTransaction" },
    { "الفحص": "عدد الفواتير الفريدة", "النتيجة": invoiceKeys.length, "ملاحظة": "حسب invoice_key" },
    { "الفحص": "تفاصيل فواتير فشل جلبها", "النتيجة": failedInvoices.length, "ملاحظة": failedInvoices.length ? "راجع صفوف الفشل" : "لا يوجد" },
    { "الفحص": "أرقام بطاقات فارغة في تفاصيل الصرف", "النتيجة": dispensingDetails.filter((row) => !row["رقم البطاقة"]).length, "ملاحظة": "يجب مراجعة المصدر إذا ظهرت قيمة أكبر من صفر" },
    { "الفحص": "بنود بلا كمية", "النتيجة": dispensingDetails.filter((row) => row["الكمية"] === null).length, "ملاحظة": "" },
    { "الفحص": "بنود بلا مصدر دواء", "النتيجة": dispensingDetails.filter((row) => row["مصدر الدواء"] === "غير متاح").length, "ملاحظة": "" },
    { "الفحص": "عمليات ملغاة/مستبعدة", "النتيجة": cancelledOrExcluded.length, "ملاحظة": "معروضة منفصلة وغير داخلة في حركة الأدوية" },
    { "الفحص": "المخزون الحالي", "النتيجة": stockRows.length, "ملاحظة": stockError ? `فشل جلب المخزون: ${stockError}` : "مصدره /get-pharmacy-stock عبر Bridge" },
    ...failedInvoices.map((row) => ({ "الفحص": "فشل جلب تفاصيل فاتورة", "النتيجة": row.invoice_key, "ملاحظة": row.error })),
  ];

  const summary = [
    { "المؤشر": "الصيدلية", "القيمة": "صيدلية الترياق الشافي", "ملاحظة": "تم استخدام جلسة Bridge مرتبطة بمعرف صيدلية الترياق المحلي" },
    { "المؤشر": "الفترة", "القيمة": "01/09/2026 - 30/09/2026", "ملاحظة": "حدود PHIF التاريخية المتاحة حسب التاريخ فقط" },
    { "المؤشر": "تاريخ إقفال التقرير", "القيمة": "30/09/2026", "ملاحظة": "" },
    { "المؤشر": "تاريخ ووقت الاستخراج", "القيمة": extractedAt, "ملاحظة": "UTC" },
    { "المؤشر": "عدد المستفيدين الفريدين", "القيمة": cards.size, "ملاحظة": "حسب رقم البطاقة كنص" },
    { "المؤشر": "عدد عمليات الصرف الصحيحة", "القيمة": invoiceSet.size - cancelledOrExcluded.length, "ملاحظة": "حسب invoice_key، مع فصل الملغاة/المرفوضة إن ظهرت" },
    { "المؤشر": "عدد بنود الأدوية", "القيمة": dispensingDetails.length, "ملاحظة": "من تفاصيل الفواتير" },
    { "المؤشر": "عدد الأدوية بعد التجميع", "القيمة": drugMovement.length, "ملاحظة": "لا يتم دمج اختلافات التركيز/الشكل/المصدر" },
    { "المؤشر": "عدد سجلات المخزون الحالي", "القيمة": stockRows.length, "ملاحظة": "ليس Snapshot تاريخي ما لم يثبت المصدر ذلك" },
    { "المؤشر": "الطلبيات/الاستلامات/التوريدات التاريخية", "القيمة": "غير مكتملة", "ملاحظة": "Bridge الحالي لا يملك endpoints قراءة لها، ولم يتم إثبات مصدر تاريخي دون تعديل وإعادة تسجيل دخول" },
  ];

  const sources = [
    { "المصدر": "حركات سبتمبر", "المسار": "POST /showPharmacyFilterTransactions ثم GET /PosTransaction", "تعريف": "حركات صرف PHIF للفترة المحددة" },
    { "المصدر": "تفاصيل الفواتير", "المسار": "GET /getTransaction/{invoice_key}", "تعريف": "أصناف فاتورة صرف المستفيد. ليست فاتورة توريد شركات." },
    { "المصدر": "المخزون الحالي", "المسار": "GET /get-pharmacy-stock", "تعريف": "Snapshot حالي وقت الاستخراج. لا يثبت رصيد 30/09 وحده." },
    { "المصدر": "طلبيات سبتمبر", "المسار": "غير متاح حاليًا", "تعريف": "يتطلب اكتشاف endpoints قراءة فقط للطلبيات" },
    { "المصدر": "فواتير التوريد والاستلامات", "المسار": "غير متاح حاليًا", "تعريف": "يجب تمييزها عن فواتير صرف المستفيدين" },
  ];

  const wb = XLSX.utils.book_new();
  addSheet(wb, "ملخص", summary);
  addSheet(wb, "تفاصيل الصرف", dispensingDetails);
  addSheet(wb, "حركة الأدوية", drugMovement);
  addSheet(wb, "طلبيات سبتمبر", unavailable("طلبيات سبتمبر", "لم يتم العثور على endpoint قراءة فقط في Bridge الحالي قبل انتهاء جلسة الاستخراج"));
  addSheet(wb, "تفاصيل الطلبيات", unavailable("تفاصيل الطلبيات", "غير متاحة من endpoints الحالية"));
  addSheet(wb, "الفواتير والاستلامات", unavailable("فواتير التوريد والاستلامات", "فواتير صرف المستفيدين المستخرجة ليست دليل استلام توريد"));
  addSheet(wb, "مخزون 30 سبتمبر", unavailable("مخزون 30 سبتمبر", "لم يتوفر snapshot تاريخي أو سجل حركة كاف لإثبات الرصيد عند الإقفال"));
  addSheet(wb, "الصلاحيات", expiryRows);
  addSheet(wb, "التوريدات المتأخرة", unavailable("التوريدات المتأخرة عند 30/09", "تتطلب حالة تاريخية للطلبيات والاستلامات غير متاحة من Bridge الحالي"));
  addSheet(wb, "جودة البيانات", quality);
  addSheet(wb, "مصادر وتعريفات", sources);
  addSheet(wb, "المخزون الحالي", stockRows);

  XLSX.writeFile(wb, OUT, { bookType: "xlsx", cellDates: true });
  const summaryJson = {
    output: join(process.cwd(), OUT),
    extracted_at: extractedAt,
    transaction_count: transactionRows.length,
    invoice_count: invoiceKeys.length,
    fetched_invoice_count: invoices.length,
    failed_invoice_count: failedInvoices.length,
    unique_card_count: cards.size,
    drug_group_count: drugMovement.length,
    current_stock_count: stockRows.length,
  };
  writeFileSync(OUT.replace(/\.xlsx$/i, ".summary.json"), JSON.stringify(summaryJson, null, 2), "utf8");
  console.log(JSON.stringify(summaryJson, null, 2));
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(1);
});
