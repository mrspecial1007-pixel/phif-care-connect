import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { CardChange } from "./phif-card-change.helpers";

export type CardChangeReview = { card_number: string; patient_id: string; fingerprint: string;
  decision: "pending" | "rejected" | "deferred" | "approved"; snapshot: CardChange };

export async function cardReviewContext() {
  const { requirePharmacySession } = await import("./pharmacy-session.server");
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const context = await requirePharmacySession();
  if (context.pharmacy_id !== "11111111-1111-1111-1111-111111111111" || !context.session.data.user_id) throw new Error("Forbidden");
  const { data: user, error } = await db.from("pharmacy_users").select("role,permissions")
    .eq("id", context.session.data.user_id).eq("pharmacy_id", context.pharmacy_id).eq("is_active", true).maybeSingle();
  const { hasPermission } = await import("./user-permissions");
  if (error || !user || !hasPermission(user.role, user.permissions as Record<string, boolean>, "dispensing_write")) throw new Error("Forbidden");
  return { ...context, db: db as any, actor: context.session.data.user_id };
}

export async function registerCardReviews(context: Awaited<ReturnType<typeof cardReviewContext>>, reviews: CardChange[]) {
  if (!reviews.length) return [] as CardChangeReview[];
  const { data, error } = await context.db.rpc("register_phif_card_reviews", {
    p_pharmacy: context.pharmacy_id, p_actor: context.actor, p_reviews: reviews,
  });
  if (error) throw new Error("تعذر تجهيز مراجعة تغيير البطاقات؛ يلزم توفر Migration البطاقات والاتصال بالخادم");
  return (data ?? []) as CardChangeReview[];
}

export const findPhifCardChanges = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => z.object({ includeDismissed: z.boolean().optional() }).parse(value))
  .handler(async ({ data }) => {
    const context = await cardReviewContext();
    const { discoverCardChanges } = await import("./phif-card-change.server");
    const reviews = await registerCardReviews(context, await discoverCardChanges(context.db, context.pharmacy_id));
    return reviews.filter(row => row.decision === "pending" || (data.includeDismissed && row.decision !== "approved"));
  });

export async function resolveCardReview(card: string, fingerprint: string, decision: "approved" | "rejected" | "deferred") {
  const context = await cardReviewContext();
  const { data, error } = await context.db.rpc("resolve_phif_card_review", {
    p_pharmacy: context.pharmacy_id, p_actor: context.actor, p_card: card,
    p_fingerprint: fingerprint, p_decision: decision,
  });
  if (error) throw new Error(error.code === "40001" ? "تغيرت البيانات؛ أعد فتح المراجعة قبل التأكيد" :
    error.code === "23505" ? "رقم البطاقة مملوك لمستفيد آخر أو يحتاج مراجعة" : "تعذر حفظ القرار؛ لم يتم تغيير البطاقات أو ربط الفواتير");
  return data as { ok: true; patient_id: string; linked_invoices: number; already_applied?: boolean };
}

export const dismissPhifCardChange = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => z.object({ card: z.string().trim().min(1).max(60), fingerprint: z.string().length(32),
    decision: z.enum(["rejected", "deferred"]) }).strict().parse(value))
  .handler(async ({ data }) => resolveCardReview(data.card, data.fingerprint, data.decision));
