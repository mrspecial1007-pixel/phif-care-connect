import { createServerFn } from "@tanstack/react-start";

/** Saved sync metadata only; never starts a Bridge request or a synchronization. */
export const getCockpitSync = createServerFn({ method: "GET" }).handler(async () => {
  const { requireTiryaqPermission } = await import("./user-management.functions");
  const session = await requireTiryaqPermission("inventory_read");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [invoices, stock] = await Promise.all([
    supabaseAdmin.from("phif_sync_runs").select("id,finished_at")
      .eq("pharmacy_id", session.pharmacy_id).eq("status", "completed")
      .order("finished_at", { ascending: false, nullsFirst: false }).order("id").limit(1).maybeSingle(),
    supabaseAdmin.from("phif_stock_sync_runs").select("id,finished_at")
      .eq("pharmacy_id", session.pharmacy_id).eq("status", "completed")
      .order("finished_at", { ascending: false, nullsFirst: false }).order("id").limit(1).maybeSingle(),
  ]);
  if (invoices.error || stock.error) throw new Error("تعذر قراءة آخر مزامنة ناجحة");
  const dates = [invoices.data?.finished_at, stock.data?.finished_at]
    .filter((value): value is string => !!value).sort();
  return { lastSuccess: dates.at(-1) ?? null, invoices: invoices.data?.finished_at ?? null,
    stock: stock.data?.finished_at ?? null };
});