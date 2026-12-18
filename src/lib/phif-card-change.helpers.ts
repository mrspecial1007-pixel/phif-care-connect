import { normalizeArabicName } from "./name-normalize";

export type CardPatient = { id: string; patient_name: string; insurance_card_number: string | null;
  is_archived: boolean; review_status: string };
export type CardInvoice = { id: string; insurance_card_number: string; beneficiary_name: string | null;
  dispensing_date: string | null; patient_id: string | null; review_status: string };
export type CardChange = { patient: CardPatient; card: string; invoices: CardInvoice[] };

export function cardIdentityEvidence(review: CardChange) {
  return { patient: review.patient, card: review.card,
    names: [...new Set(review.invoices.map(row => row.beneficiary_name))].sort() };
}

// Exact normalized names suggest a review, never establish identity.
export function suggestCardChanges(patients: CardPatient[], invoices: CardInvoice[], ownedCards: Set<string>): CardChange[] {
  const names = new Map<string, CardPatient[]>();
  for (const patient of patients) {
    const name = normalizeArabicName(patient.patient_name);
    if (name) names.set(name, [...(names.get(name) ?? []), patient]);
  }
  const groups = new Map<string, CardInvoice[]>();
  for (const invoice of invoices) {
    const card = invoice.insurance_card_number;
    if (!card?.trim() || card !== card.trim() || ownedCards.has(card)) continue;
    groups.set(card, [...(groups.get(card) ?? []), invoice]);
  }
  const result: CardChange[] = [];
  for (const [card, rows] of groups) {
    if (rows.some(row => row.patient_id || row.review_status !== "pending")) continue;
    const normalized = new Set(rows.map(row => normalizeArabicName(row.beneficiary_name)));
    if (normalized.size !== 1 || normalized.has("")) continue;
    const candidates = names.get([...normalized][0]) ?? [];
    if (candidates.length !== 1) continue;
    const patient = candidates[0];
    if (patient.is_archived || patient.review_status !== "ok" || !patient.insurance_card_number) continue;
    result.push({ patient, card, invoices: [...rows].sort((a, b) => a.id.localeCompare(b.id)) });
  }
  // Two new numbers for the same person require manual investigation.
  const counts = new Map<string, number>();
  for (const row of result) counts.set(row.patient.id, (counts.get(row.patient.id) ?? 0) + 1);
  return result.filter(row => counts.get(row.patient.id) === 1);
}

export const cardChangeConfirmation = "هل هذا نفس المستفيد؟ إذا وافقت، تصبح البطاقة الجديدة هي الحالية، وتبقى القديمة محفوظة كبطاقة سابقة، مع الاحتفاظ بجميع حركات الصرف";
