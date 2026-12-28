import { ordersReportSchema } from "./phif-orders-snapshot.helpers";
import { manualSyncError } from "./phif-manual-sync.server";

const knownOrderFailures = [
  "Incomplete order read", "Invalid order fields", "Invalid order line fields",
  "Stale order read", "Stale order read: receipt timestamp already observed", "Incomplete orders; existing order omitted", "Duplicate order identity",
  "Invalid order identity", "Invalid or duplicate line", "Order line identity changed",
  "Invalid read timestamp", "Forbidden", "Version conflict", "PHIF_SYNC_LEASE_EXPIRED",
] as const;

export function ordersSaveDiagnostic(error: unknown) {
  const value = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : {};
  const code = typeof value.code === "string" && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(value.code)
    ? value.code : null;
  const message = typeof value.message === "string" ? value.message : "";
  const reason = knownOrderFailures.find(item => message === item) ?? "other";
  return { code, reason };
}

type IdentityField = "order_id" | "order_number" | "medicine" | "batch" | "order_created_at";
function safeIdentityId(value: unknown) {
  return typeof value === "string" && /^\d{1,18}$/.test(value) ? value : "[redacted]";
}

export async function diagnoseOrderIdentity(db: any, pharmacyId: string, report: any) {
  const lines = report.orders.flatMap((order: any) => order.lines.map((line: any) => ({ order, line })));
  const conflicts: { orderId: string; lineId: string; fields: IdentityField[] }[] = [];
  for (let start = 0; start < lines.length; start += 100) {
    const batch = lines.slice(start, start + 100);
    const byId = new Map(batch.map((entry: any) => [entry.line.id, entry]));
    let from = 0;
    for (;;) {
      const { data, error } = await db.from("phif_order_receipts")
        .select("line_id,order_id,order_number,order_created_at,medicine,batch")
        .eq("pharmacy_id", pharmacyId).in("line_id", batch.map((entry: any) => entry.line.id))
        .order("line_id").range(from, from + 999);
      if (error) throw new Error("Identity diagnostic read failed");
      for (const saved of data ?? []) {
        const entry: any = byId.get(saved.line_id);
        if (!entry) continue;
        const fields: IdentityField[] = [];
        if (saved.order_id !== entry.order.id) fields.push("order_id");
        if (saved.order_number !== entry.order.number) fields.push("order_number");
        if ((saved.medicine ?? null) !== (entry.line.medicine ?? null)) fields.push("medicine");
        if ((saved.batch ?? null) !== (entry.line.batch ?? null)) fields.push("batch");
        const savedDate = saved.order_created_at == null ? null : Date.parse(saved.order_created_at);
        const newDate = entry.order.createdAt == null ? null : Date.parse(entry.order.createdAt);
        if (savedDate !== newDate) fields.push("order_created_at");
        if (fields.length) conflicts.push({
          orderId: safeIdentityId(entry.order.id),
          lineId: safeIdentityId(entry.line.id),
          fields,
        });
      }
      if (!data?.length) break;
      from += data.length;
    }
  }
  return conflicts;
}

/** The shared report contains no user key or session credentials. Each response is re-signed for its reader. */
export async function loadCloudOrders(db: any, pharmacyId: string) {
  const { data, error } = await db.from("phif_order_snapshots").select("pharmacy_id,report,version,fetched_at")
    .eq("pharmacy_id", pharmacyId).maybeSingle();
  if (error) return { ready: false, report: null, version: 0, error: manualSyncError(error).message };
  if (!data) return { ready: true, report: null, version: 0, error: null };
  const parsed = ordersReportSchema.safeParse(data.report);
  if (data.pharmacy_id !== pharmacyId || !parsed.success || !parsed.data.complete
    || parsed.data.orders.some(o => o.lines.some(l => l.approvedQuantity === 0))
    || !Number.isInteger(data.version) || data.version < 1
    || Date.parse(data.fetched_at) !== Date.parse(parsed.data.fetchedAt))
    return { ready: false, report: null, version: 0, error: "تعذر التحقق من نسخة الطلبيات المركزية؛ لم تُستبدل النسخة السابقة" };
  return { ready: true, report: parsed.data, version: data.version as number, error: null };
}

export async function completeCloudOrders(db: any, pharmacyId: string, actorId: string, op: { id: string; snapshot_version: number }, report: unknown) {
  const parsed = ordersReportSchema.parse(report);
  if (!parsed.complete || parsed.orders.some(o => o.lines.some(l => l.approvedQuantity === 0))) throw new Error("قراءة طلبيات غير مكتملة");
  const { error } = await db.rpc("complete_phif_orders_sync", { p_pharmacy_id: pharmacyId, p_actor_id: actorId,
    p_operation_id: op.id, p_expected_version: op.snapshot_version, p_report: parsed });
  if (error) console.warn("[phif-orders-save]", { operationId: op.id, stage: "rpc", ...ordersSaveDiagnostic(error) });
  if (error && ordersSaveDiagnostic(error).reason === "Order line identity changed") {
    try {
      const conflicts = await diagnoseOrderIdentity(db, pharmacyId, parsed);
      console.warn("[phif-orders-identity]", { operationId: op.id, conflicts: conflicts.slice(0, 20),
        count: conflicts.length, truncated: conflicts.length > 20 });
    } catch {
      console.warn("[phif-orders-identity]", { operationId: op.id, stage: "diagnostic_read_failed" });
    }
  }
  // A network acknowledgement alone is not sufficient: read the committed report back.
  const saved = await loadCloudOrders(db, pharmacyId);
  if (!saved.ready || !saved.report || saved.report.fetchedAt !== parsed.fetchedAt
    || JSON.stringify(saved.report) !== JSON.stringify(parsed)) {
    console.warn("[phif-orders-save]", { operationId: op.id, stage: "readback",
      ready: saved.ready, hasReport: !!saved.report, timestampMatches: saved.report?.fetchedAt === parsed.fetchedAt });
    if (error) throw manualSyncError(error);
    throw new Error("لم يمكن تأكيد النسخة المحفوظة بعد التحديث؛ أعد قراءة Cloud قبل تكرار المزامنة");
  }
  if (error) {
    const outcome = await db.from("phif_manual_sync_operations").select("status").eq("pharmacy_id", pharmacyId)
      .eq("actor_id", actorId).eq("id", op.id).maybeSingle();
    if (outcome.error || outcome.data?.status !== "completed" || saved.version !== op.snapshot_version + 1) throw manualSyncError(error);
  }
  return saved.report;
}
