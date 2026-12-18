import { type ExternalEvent } from "./patient-care.helpers";

const careFields = {
  external_dispensing_events: "id,pharmacy_id,patient_id,dispensing_date,pharmacy_name,notes,is_cancelled,version,created_at,updated_at",
  patient_special_treatments: "id,pharmacy_id,patient_id,medicine_name,strength,manufacturer,treatment_type,alternative_for,notes,is_deleted,version,created_at,updated_at",
};
const summaryFields = {
  external_dispensing_events: "id,patient_id,dispensing_date,is_cancelled,version",
  patient_special_treatments: "id,patient_id,is_deleted",
};

export async function loadPatientCare(db: any, pharmacyId: string, patientIds: string[], options: { summary?: boolean } = {}) {
  const ids = [...new Set(patientIds)], allowed = new Set(ids);
  async function read(table: keyof typeof careFields) {
    const rows: any[] = [], seen = new Set<string>();
    if (!ids.length) return { rows, available: true };
    let expected: number | null = null;
    for (let from = 0; ;) {
        let query = db.from(table).select((options.summary ? summaryFields : careFields)[table], from === 0 ? { count: "exact" } : undefined).eq("pharmacy_id", pharmacyId);
        // Large lists use a pharmacy-scoped scan rather than many serial IN requests.
        if (ids.length <= 100) query = query.in("patient_id", ids);
        const { data, error, count } = await query.order("id").range(from, from + 499);
        if (error) {
          if (["42P01", "PGRST205"].includes(error.code)) return { rows: [], available: false };
          throw new Error("تعذر قراءة بيانات متابعة المستفيد");
        }
        if (from === 0 && typeof count === "number") expected = count;
        const page = data ?? [];
        if (!page.length) {
          if (expected !== null && from < expected) throw new Error("تعذر تأكيد اكتمال بيانات متابعة المستفيد");
          break;
        }
        for (const row of page) {
          if (!row.id || seen.has(row.id)) throw new Error("تعذر تأكيد اكتمال بيانات متابعة المستفيد");
          seen.add(row.id);
          if (allowed.has(row.patient_id)) rows.push(row);
        }
        // Advance by the returned length, including when the API has a lower page cap.
        from += page.length;
        if (expected !== null && from >= expected) break;
    }
    return { rows, available: true };
  }
  const [eventRead, treatmentRead] = await Promise.all([read("external_dispensing_events"), read("patient_special_treatments")]);
  const events: ExternalEvent[] = eventRead.rows, treatments = treatmentRead.rows;
  const latest = new Map<string, ExternalEvent>(), counts = new Map<string, number>();
  for (const event of events) {
    const previous = latest.get(event.patient_id);
    if (!event.is_cancelled && (!previous || event.dispensing_date > previous.dispensing_date)) latest.set(event.patient_id, event);
  }
  for (const treatment of treatments) if (!treatment.is_deleted) counts.set(treatment.patient_id, (counts.get(treatment.patient_id) ?? 0) + 1);
  return { available: eventRead.available && treatmentRead.available, events, treatments,
    forPatient: (id: string) => ({ event: latest.get(id) ?? null, special_treatments_count: counts.get(id) ?? 0 }) };
}
