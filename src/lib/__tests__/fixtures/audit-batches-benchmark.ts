// Synthetic database only. Each call models a fresh request, with no shared server state.
import { runDefinitionAuditBatch } from "../../definition-audit-batches.server";
const count = Number(process.argv[2] || 6150);
process.env.SESSION_SECRET = "synthetic-benchmark-secret";
let reads = 0,
  exactCounts = 0,
  peakHeap = 0;
const id = (prefix: string, n: number) => prefix + String(n).padStart(8, "0");
const invoiceCount = Math.ceil(count / 4);
const db = {
  from(table: string) {
    let exact = false;
    const q: any = {
      select: (_: unknown, options: any) => {
        exact = options?.count === "exact";
        return q;
      },
      eq: () => q,
      order: () => q,
      range: async (from: number, to: number) => {
        reads++;
        if (exact) exactCounts++;
        peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
        const total =
          table === "phif_invoice_items"
            ? count
            : table === "phif_invoices"
              ? invoiceCount
              : table === "phif_stock_items"
                ? 1033
                : table === "phif_report_box_settings"
                  ? 130
                  : 0;
        const data = Array.from({ length: Math.max(0, Math.min(to + 1, total) - from) }, (_, i) => {
          const n = from + i;
          if (table === "phif_invoices")
            return {
              id: id("v", n),
              pharmacy_id: "own",
              invoice_number: String(n),
              dispensing_date: "2026-11-01",
            };
          if (table === "phif_stock_items")
            return {
              id: id("s", n),
              pharmacy_id: "own",
              source_stock_id: id("s", n),
              brand_name: `Brand ${n}`,
              active_ingredient: `Medicine ${n % 250}`,
              strength: n % 2 ? "10MG" : "20MG",
              dosage_unit: "tablet",
              package_quantity: n % 2 ? 28 : 30,
              is_current: true,
              source_quantity_unit: "tablet",
              cost_price: 1,
              sale_price: 2,
            };
          if (table === "phif_report_box_settings")
            return {
              id: id("d", n),
              pharmacy_id: "own",
              item_identity: JSON.stringify([`medicine ${n}`, n % 2 ? "10mg" : "20mg", "tablet"]),
              units_per_box: n % 2 ? 28 : 30,
              base_unit: "tablet",
              supplier_quantity_unit: "TAB",
              supplier_unit_exceptions: {},
              version: 2,
            };
          return {
            id: id("i", n),
            phif_invoice_id: id("v", Math.floor(n / 4)),
            phif_invoices: { pharmacy_id: "own" },
            active_ingredient: `Medicine ${n % 250}`,
            strength: n % 2 ? "10MG" : "20MG",
            brand: `Brand ${n % 500}`,
            quantity: n % 11 ? 30 : null,
            source_classification: n % 3 ? "phif-supplier" : "actual-supplier",
            metadata: {
              dosage_form: "tablet",
              quantity_unit: "tablet",
              package_quantity: n % 2 ? 28 : 30,
            },
            phif_financial_fields: { total_amount: 12.345 },
          };
        });
        return { data, count: exact ? total : null };
      },
    };
    return q;
  },
};
let checkpoint: string | undefined,
  requests = 0,
  maxTokenBytes = 0,
  maxMs = 0,
  maxCpuMs = 0;
const stages: Record<string, { requests: number; maxMs: number; maxCpuMs: number }> = {};
const start = performance.now();
let last: Awaited<ReturnType<typeof runDefinitionAuditBatch>>;
do {
  const began = performance.now(),
    cpu = process.cpuUsage(),
    before = reads;
  last = await runDefinitionAuditBatch(db, "own", "admin", checkpoint);
  if (reads - before > 1) throw new Error("Multiple pages in one request");
  const elapsed = performance.now() - began,
    used = process.cpuUsage(cpu),
    cpuMs = (used.user + used.system) / 1000;
  const stats = (stages[last.progress.stage] ||= { requests: 0, maxMs: 0, maxCpuMs: 0 });
  stats.requests++;
  stats.maxMs = Math.max(stats.maxMs, elapsed);
  stats.maxCpuMs = Math.max(stats.maxCpuMs, cpuMs);
  requests++;
  maxMs = Math.max(maxMs, elapsed);
  maxCpuMs = Math.max(maxCpuMs, cpuMs);
  checkpoint = last.checkpoint || undefined;
  maxTokenBytes = Math.max(maxTokenBytes, checkpoint?.length || 0);
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
} while (!last.report);
console.log(
  JSON.stringify(
    {
      items: count,
      coverage: last.report.coverage,
      inspected: last.report.counts.items,
      verified: last.report.manifest.find((m) => m.source === "items")?.verificationCount,
      requests,
      reads,
      exactCounts,
      elapsedMs: Math.round(performance.now() - start),
      maxRequestMs: Math.round(maxMs),
      maxRequestCpuMs: Math.round(maxCpuMs),
      sampledPeakHeapMiB: +(peakHeap / 1048576).toFixed(2),
      processMaxRSSMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2),
      maxTokenBytes,
      finalResponseBytes: Buffer.byteLength(JSON.stringify(last)),
      stages,
    },
    null,
    2,
  ),
);
if (last.report.coverage !== "observed_stable" || last.report.counts.items !== count)
  process.exitCode = 1;
