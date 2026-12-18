import { cardIdentityEvidence, suggestCardChanges, type CardPatient, type CardInvoice } from "./phif-card-change.helpers";

// Continue through smaller server page caps; never infer completeness from a short page.
export async function readCardPages(query: () => any): Promise<any[]> {
  const rows: any[] = [];
  const seen = new Set<string>();
  for (;;) {
    const { data, error } = await query().order("id").range(rows.length, rows.length + 499);
    if (error) throw new Error("تعذر قراءة بيانات مراجعة البطاقات");
    if (!data?.length) return rows;
    for (const row of data) {
      if (!row.id || seen.has(row.id)) throw new Error("تغيرت بيانات المراجعة؛ أعد المحاولة");
      seen.add(row.id); rows.push(row);
    }
  }
}

export async function discoverCardChanges(db: any, pharmacyId: string) {
  const [patients, access, invoices, cards] = await Promise.all([
    readCardPages(() => db.from("patients").select("id,patient_name,insurance_card_number,is_archived,review_status")),
    readCardPages(() => db.from("patient_pharmacy_access").select("id,patient_id").eq("pharmacy_id", pharmacyId)),
    readCardPages(() => db.from("phif_invoices").select("id,insurance_card_number,beneficiary_name,dispensing_date,patient_id,review_status").eq("pharmacy_id", pharmacyId)),
    readCardPages(() => db.from("patient_insurance_cards").select("id,patient_id,card_number,status")),
  ]);
  const ids = new Set(access.map(row => row.patient_id));
  const owned = new Set<string>([...cards.map(row => row.card_number), ...patients.map(row => row.insurance_card_number)].filter(Boolean));
  const currentCards = new Map<string, string[]>();
  for (const row of cards) if (row.status === "current") currentCards.set(row.patient_id, [...(currentCards.get(row.patient_id) ?? []), row.card_number]);
  const scoped = patients.filter(row => ids.has(row.id)).map(row => {
    const current = currentCards.get(row.id) ?? [];
    return current.some(card => card !== row.insurance_card_number) || current.length > 1 ? { ...row, review_status: "needs_review" } : row;
  });
  return suggestCardChanges(scoped as CardPatient[], invoices as CardInvoice[], owned);
}

export async function assertNoPendingCardChange(db: any, pharmacyId: string, card: string | null, name: string) {
  const { normalizeArabicName } = await import("./name-normalize");
  const { isDeepStrictEqual } = await import("node:util");
  const proposals = await discoverCardChanges(db, pharmacyId);
  const relevant = proposals.filter(row => row.card === card || normalizeArabicName(row.patient.patient_name) === normalizeArabicName(name));
  if (!relevant.length) return;
  const { data, error } = await db.from("phif_card_change_reviews").select("card_number,snapshot,decision")
    .eq("pharmacy_id", pharmacyId).in("card_number", relevant.map(row => row.card));
  if (error || relevant.some(row => !data?.some((saved: any) => saved.decision === "rejected" && isDeepStrictEqual(cardIdentityEvidence(saved.snapshot), cardIdentityEvidence(row))))) {
    throw new Error("يوجد اقتراح تغيير بطاقة لهذا المستفيد؛ راجعه في مراجعة فواتير PHIF قبل إضافة مستفيد جديد");
  }
}
