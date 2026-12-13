import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { externalInput, treatmentInput } from "./patient-care.helpers";

const mutation = z.object({ patient_id: z.string().uuid(), id: z.string().uuid(),
  version: z.number().int().nonnegative(), operation: z.enum(["save", "remove"]),
  kind: z.enum(["treatment", "external"]), values: z.unknown() }).strict();

export async function patientCareContext(patientId: string, write = false) {
  const { requirePharmacySession } = await import("./pharmacy-session.server");
  const { supabaseAdmin: db } = await import("@/integrations/supabase/client.server");
  const { authorizePatientForSessionPharmacy, TIRYAQ_PHARMACY_NAME } = await import("./pharmacy-isolation");
  const context = await requirePharmacySession();
  const actor = context.session.data;
  if (actor.user_id || actor.user_role === "admin" || actor.user_role === "employee") {
    if (!actor.user_id) throw new Error("Forbidden");
    const { data: currentUser, error } = await db.from("pharmacy_users").select("role,permissions")
      .eq("id", actor.user_id).eq("pharmacy_id", context.pharmacy_id).eq("is_active", true).maybeSingle();
    if (error || !currentUser) throw new Error("Forbidden");
    if (write && context.pharmacy_name === TIRYAQ_PHARMACY_NAME) {
      const { hasPermission } = await import("./user-permissions");
      if (!hasPermission(currentUser.role, currentUser.permissions as Record<string, boolean>, "dispensing_write")) throw new Error("Forbidden");
    }
  }
  if (write && context.pharmacy_name === TIRYAQ_PHARMACY_NAME) {
    const { requireTiryaqPermission } = await import("./user-management.functions");
    await requireTiryaqPermission("dispensing_write");
  }
  if (!await authorizePatientForSessionPharmacy(db, context.pharmacy_id, patientId)) throw new Error("Patient not found");
  return { ...context, db };
}

export const getPatientCare = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => z.object({ patient_id: z.string().uuid() }).strict().parse(value))
  .handler(async ({ data }) => {
    const { db, pharmacy_id } = await patientCareContext(data.patient_id);
    const { loadPatientCare } = await import("./patient-care.server");
    const care = await loadPatientCare(db, pharmacy_id, [data.patient_id]);
    return { available: care.available, treatments: care.treatments.filter(t => !t.is_deleted),
      events: care.events, ...care.forPatient(data.patient_id) };
  });

/** Client-generated UUID remains stable across retries; version 0 means create. */
export const mutatePatientCare = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => mutation.parse(value))
  .handler(async ({ data }) => {
    const { db, pharmacy_id, session } = await patientCareContext(data.patient_id, true);
    const values = data.operation === "remove" ? {} : (data.kind === "treatment" ? treatmentInput : externalInput).parse(data.values);
    const { data: result, error } = await (db as any).rpc("mutate_patient_care", {
      p_pharmacy_id: pharmacy_id, p_patient_id: data.patient_id, p_id: data.id,
      p_version: data.version, p_kind: data.kind, p_operation: data.operation, p_values: values,
      p_actor: session.data.user_id ?? null,
    });
    if (error) throw new Error(error.code === "23505" ? "يوجد تسجيل صرف خارجي لهذا اليوم بالفعل" :
      error.code === "40001" ? "تغير السجل؛ أعد تحميل البيانات قبل الحفظ" : "تعذر حفظ بيانات متابعة المستفيد");
    return result;
  });
