import { latestExternal, type ExternalEvent } from "./patient-care.helpers";

export async function loadPatientCare(db: any, pharmacyId: string, patientIds: string[]) {
  const events: ExternalEvent[] = [], treatments: any[] = [];
  let available = true;
  for (let offset = 0; offset < patientIds.length; offset += 100) {
    for (const table of ["external_dispensing_events", "patient_special_treatments"]) {
      for (let from = 0; ; from += 500) {
        const { data, error } = await db.from(table).select("*").eq("pharmacy_id", pharmacyId)
          .in("patient_id", patientIds.slice(offset, offset + 100)).order("id").range(from, from + 499);
        if (error) {
          if (["42P01", "PGRST205"].includes(error.code)) { available = false; break; }
          throw new Error("تعذر قراءة بيانات متابعة المستفيد");
        }
        (table === "external_dispensing_events" ? events : treatments).push(...(data ?? []));
        if ((data ?? []).length < 500) break;
      }
    }
  }
  return { available, events, treatments,
    forPatient: (id: string) => ({ event: latestExternal(events.filter(e => e.patient_id === id)),
      special_treatments_count: treatments.filter(t => t.patient_id === id && !t.is_deleted).length }) };
}
