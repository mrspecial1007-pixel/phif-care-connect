import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { loadMedicationFollowUps, medicationFollowUpState, FOLLOW_UP_MIGRATION_MESSAGE, type MedicationFollowUp } from "@/lib/phif-medication-follow-up";

const TIRYAQ_PHARMACY_NAME = "صيدلية الترياق الشافي";

const listSchema = z.object({
  search: z.string().trim().max(120).optional(),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const detailSchema = z.object({
  id: z.string().uuid(),
});

const patientInvoicesSchema = z.object({
  patientId: z.string().uuid(),
});

const reviewListSchema = z.object({
  search: z.string().trim().max(120).optional(),
  includeRejected: z.boolean().optional(),
});

const cardSchema = z.object({
  insurance_card_number: z.string().trim().min(1).max(60),
});

const createPatientFromInvoiceSchema = cardSchema.extend({
  patient_name: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(500).optional().nullable(),
  confirm_existing_patient: z.boolean().optional(),
});

const linkExistingPatientSchema = cardSchema.extend({
  patient_id: z.string().uuid(),
  confirm_card_mismatch: z.boolean().optional(),
  fingerprint: z.string().length(32).optional(),
});

const addPatientCardSchema = cardSchema.extend({
  patient_id: z.string().uuid(),
  make_current: z.boolean().optional(),
});

export type PhifInvoiceArchiveRow = {
  id: string;
  invoice_key: string;
  invoice_number: string | null;
  insurance_card_number: string | null;
  beneficiary_name: string | null;
  dispensing_date: string | null;
  dispensing_time: string | null;
  status: string | null;
  synced_at: string;
  item_count: number;
  match_status: "matched" | "not_matched";
  review_status: "pending" | "linked" | "rejected";
  patient_id: string | null;
};

export type PhifInvoiceArchiveDetail = PhifInvoiceArchiveRow & {
  metadata: Record<string, unknown>;
  items: {
    id: string;
    phif_item_id: string | null;
    active_ingredient: string | null;
    strength: string | null;
    brand: string | null;
    quantity: number | null;
    supplier: string | null;
    source_classification: string | null;
    phif_financial_fields: Record<string, unknown>;
    metadata: Record<string, unknown>;
    created_at: string;
  }[];
};

export type PhifInvoiceReviewCase = {
  insurance_card_number: string;
  beneficiary_name: string | null;
  invoice_count: number;
  latest_dispensing_date: string | null;
  latest_synced_at: string | null;
  review_status: "pending" | "rejected";
  invoices: PhifInvoiceArchiveRow[];
};

export type PhifMedicationProfileMovement = {
  invoice_id: string;
  invoice_key: string;
  invoice_number: string | null;
  dispensing_date: string | null;
  status: string | null;
  quantity: number | null;
  active_ingredient: string | null;
  strength: string | null;
  brand: string | null;
  phif_item_id?: string | null;
  supplier?: string | null;
  source_classification: string | null;
};

export type PhifMedicationProfileItem = {
  identity_key: string;
  brand: string | null;
  active_ingredient: string | null;
  strength: string | null;
  dosage_form: string | null;
  latest_quantity: number | null;
  total_quantity: number;
  latest_dispensing_date: string | null;
  next_due_date: string | null;
  days_until_due: number | null;
  needs_review: boolean;
  review_reasons: string[];
  movements: PhifMedicationProfileMovement[];
  follow_up_status?: "active" | "stopped";
  stopped_reason?: string | null;
  stopped_at?: string | null;
  new_dispensing_while_stopped?: boolean;
};

export type PhifDispensingReconciliationRow = {
  kind: "manual_matches_phif" | "date_mismatch" | "phif_without_manual" | "manual_without_phif" | "ambiguous";
  manual_transaction_id: string | null;
  manual_date: string | null;
  manual_type: string | null;
  phif_invoice_id: string | null;
  phif_invoice_number: string | null;
  phif_date: string | null;
  reason: string;
};

export type PhifMedicationProfile = {
  items: PhifMedicationProfileItem[];
  nearest_due_date: string | null;
  nearest_due_items: string[];
  nearest_due_item_count: number;
  due_summaries: PhifDueSummary[];
  reconciliation: PhifDispensingReconciliationRow[];
  follow_up_available?: boolean;
};

export type PhifDueSummary = {
  next_due_date: string;
  item_count: number;
  days_until_due: number | null;
};

async function requireTiryaqPhifArchiveAccess() {
  const { requirePharmacySession } = await import("@/lib/pharmacy-session.server");
  const session = await requirePharmacySession();
  if (session.pharmacy_name !== TIRYAQ_PHARMACY_NAME) {
    throw new Error("Unauthorized: PHIF invoice archive is only available for Tiryaq pharmacy");
  }
  return session;
}

function normalizeSearch(value: string | undefined) {
  return value?.trim() || "";
}

function chunks<T>(values: T[], size = 100) {
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    batches.push(values.slice(index, index + size));
  }
  return batches;
}

async function patientAccessSets(admin: any, pharmacyId: string) {
  const { patientAccessSetsForSession } = await import("@/lib/pharmacy-isolation");
  return patientAccessSetsForSession(admin, pharmacyId);
}

async function accessiblePatientsByCard(admin: any, pharmacyId: string, cards: (string | null)[]) {
  const uniqueCards = [...new Set(cards.filter(Boolean) as string[])];
  const matches = new Map<string, string>();
  if (uniqueCards.length === 0) return matches;

  const { served, anyTx, excluded, accessTableEnforced } = await patientAccessSets(admin, pharmacyId);

  for (const batch of chunks(uniqueCards)) {
    const { data: cardRows, error: cardError } = await admin
      .from("patient_insurance_cards")
      .select("patient_id, card_number")
      .in("card_number", batch);
    if (!cardError) {
      for (const row of cardRows ?? []) {
        if (!row.patient_id || !row.card_number || excluded.has(row.patient_id)) continue;
        if (accessTableEnforced ? served.has(row.patient_id) : served.has(row.patient_id) || !anyTx.has(row.patient_id)) {
          matches.set(row.card_number, row.patient_id);
        }
      }
    } else if (!isMissingPatientCardsTable(cardError)) {
      throw new Error(cardError.message);
    }
  }

  for (const batch of chunks(uniqueCards)) {
    const { data: patients, error } = await admin
      .from("patients")
      .select("id, insurance_card_number")
      .in("insurance_card_number", batch);
    if (error) throw new Error(error.message);

    for (const patient of patients ?? []) {
      if (!patient?.id || !patient.insurance_card_number || excluded.has(patient.id)) continue;
      if (accessTableEnforced ? served.has(patient.id) : served.has(patient.id) || !anyTx.has(patient.id)) {
        matches.set(patient.insurance_card_number, patient.id);
      }
    }
  }
  return matches;
}

async function patientInsuranceCards(admin: any, patientId: string, currentCard?: string | null) {
  const cards = new Set<string>();
  if (currentCard) cards.add(currentCard);
  const { data, error } = await admin
    .from("patient_insurance_cards")
    .select("card_number")
    .eq("patient_id", patientId);
  if (!error) {
    for (const row of data ?? []) {
      if (row.card_number) cards.add(row.card_number);
    }
  }
  return [...cards];
}

async function patientInsuranceCardRows(admin: any, patientId: string, currentCard?: string | null) {
  const rows: { card_number: string; status: "current" | "previous"; source: string | null; linked_at: string | null; retired_at: string | null }[] = [];
  const seen = new Set<string>();
  const { data, error } = await admin
    .from("patient_insurance_cards")
    .select("card_number, status, source, linked_at, retired_at")
    .eq("patient_id", patientId)
    .order("status", { ascending: true })
    .order("linked_at", { ascending: false });
  if (error) {
    if (isMissingPatientCardsTable(error)) {
      return {
        cards: currentCard
          ? [{ card_number: currentCard, status: "current" as const, source: "patients", linked_at: null, retired_at: null }]
          : [],
        table_missing: true,
      };
    }
    throw new Error(error.message);
  }
  for (const row of data ?? []) {
    const card = row.card_number?.trim();
    if (!card || seen.has(card)) continue;
    seen.add(card);
    rows.push({
      card_number: card,
      status: row.status === "previous" ? "previous" : "current",
      source: row.source ?? null,
      linked_at: row.linked_at ?? null,
      retired_at: row.retired_at ?? null,
    });
  }
  if (currentCard && !seen.has(currentCard)) {
    rows.unshift({ card_number: currentCard, status: "current", source: "patients", linked_at: null, retired_at: null });
  }
  return { cards: rows, table_missing: false };
}

async function phifInvoicesForPatientCards(admin: any, pharmacyId: string, patientId: string, cards: string[], limit = 500) {
  const invoicesById = new Map<string, any>();
  const byPatient = await admin
    .from("phif_invoices")
    .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
    .eq("pharmacy_id", pharmacyId)
    .eq("patient_id", patientId)
    .order("dispensing_date", { ascending: false, nullsFirst: false })
    .order("synced_at", { ascending: false })
    .limit(limit);
  if (byPatient.error) throw new Error(byPatient.error.message);
  for (const invoice of byPatient.data ?? []) invoicesById.set(invoice.id, invoice);

  if (cards.length > 0) {
    const byCards = await admin
      .from("phif_invoices")
      .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
      .eq("pharmacy_id", pharmacyId)
      .in("insurance_card_number", cards)
      .order("dispensing_date", { ascending: false, nullsFirst: false })
      .order("synced_at", { ascending: false })
      .limit(limit);
    if (byCards.error) throw new Error(byCards.error.message);
    for (const invoice of byCards.data ?? []) invoicesById.set(invoice.id, invoice);
  }

  return [...invoicesById.values()].sort((a, b) =>
    String(b.dispensing_date ?? b.synced_at ?? "").localeCompare(String(a.dispensing_date ?? a.synced_at ?? "")),
  );
}

function isMissingPatientCardsTable(error: any) {
  const message = String(error?.message ?? "");
  return message.includes("patient_insurance_cards") || error?.code === "42P01";
}

async function requirePatientCardsTable(error: any): Promise<never> {
  if (isMissingPatientCardsTable(error)) {
    throw new Error("جدول بطاقات المستفيد غير مطبق بعد. طبّق migration الخاص بـ patient_insurance_cards أولًا.");
  }
  throw new Error(error?.message ?? "تعذر حفظ رقم البطاقة");
}

async function assertCardIsNotOwnedByAnotherPatient(admin: any, card: string, patientId: string) {
  const owner = await findGlobalPatientByCard(admin, card);
  if (owner.conflict) {
    throw new Error("رقم البطاقة مرتبط ببيانات متعارضة ويحتاج مراجعة قبل الربط.");
  }
  if (owner.patient_id && owner.patient_id !== patientId) {
    throw new Error("رقم البطاقة مرتبط بمستفيد آخر ولا يمكن ربطه تلقائيًا.");
  }
}

async function findGlobalPatientByCard(admin: any, card: string) {
  const owners = new Set<string>();
  const { data: cardOwner, error: cardError } = await admin
    .from("patient_insurance_cards")
    .select("patient_id")
    .eq("card_number", card)
    .maybeSingle();
  if (cardError) await requirePatientCardsTable(cardError);
  if (cardOwner?.patient_id) owners.add(cardOwner.patient_id);

  const { data: patientOwner, error: patientError } = await admin
    .from("patients")
    .select("id")
    .eq("insurance_card_number", card)
    .maybeSingle();
  if (patientError) throw new Error(patientError.message);
  if (patientOwner?.id) owners.add(patientOwner.id);

  return {
    patient_id: owners.size === 1 ? [...owners][0] : null,
    conflict: owners.size > 1,
  };
}

async function setCurrentPatientInsuranceCard(admin: any, patientId: string, card: string, source: "manual" | "phif_review" = "manual") {
  const clean = card.trim();
  if (!clean) throw new Error("رقم البطاقة مطلوب");
  await assertCardIsNotOwnedByAnotherPatient(admin, clean, patientId);

  const { data: patient, error: patientError } = await admin
    .from("patients")
    .select("id, insurance_card_number")
    .eq("id", patientId)
    .maybeSingle();
  if (patientError) throw new Error(patientError.message);
  if (!patient) throw new Error("Patient not found");

  const now = new Date().toISOString();
  const previousCard = patient.insurance_card_number?.trim() || null;

  const { error: retireError } = await admin
    .from("patient_insurance_cards")
    .update({ status: "previous", retired_at: now })
    .eq("patient_id", patientId)
    .eq("status", "current");
  if (retireError) await requirePatientCardsTable(retireError);

  if (previousCard && previousCard !== clean) {
    const { data: existingPrevious, error: previousLookupError } = await admin
      .from("patient_insurance_cards")
      .select("id")
      .eq("card_number", previousCard)
      .maybeSingle();
    if (previousLookupError) await requirePatientCardsTable(previousLookupError);
    if (!existingPrevious) {
      const { error: previousInsertError } = await admin.from("patient_insurance_cards").insert({
        patient_id: patientId,
        card_number: previousCard,
        status: "previous",
        source,
        retired_at: now,
      });
      if (previousInsertError) await requirePatientCardsTable(previousInsertError);
    }
  }

  const { data: existingCard, error: lookupError } = await admin
    .from("patient_insurance_cards")
    .select("id, patient_id")
    .eq("card_number", clean)
    .maybeSingle();
  if (lookupError) await requirePatientCardsTable(lookupError);
  if (existingCard?.patient_id && existingCard.patient_id !== patientId) {
    throw new Error("رقم البطاقة مرتبط بمستفيد آخر ولا يمكن ربطه تلقائيًا.");
  }

  if (existingCard?.id) {
    const { error } = await admin
      .from("patient_insurance_cards")
      .update({ patient_id: patientId, status: "current", source, retired_at: null, linked_at: now })
      .eq("id", existingCard.id);
    if (error) await requirePatientCardsTable(error);
  } else {
    const { error } = await admin.from("patient_insurance_cards").insert({
      patient_id: patientId,
      card_number: clean,
      status: "current",
      source,
      retired_at: null,
      linked_at: now,
    });
    if (error) await requirePatientCardsTable(error);
  }

  const { error: updatePatientError } = await admin
    .from("patients")
    .update({ insurance_card_number: clean })
    .eq("id", patientId);
  if (updatePatientError) throw new Error(updatePatientError.message);
}

async function itemCounts(admin: any, invoiceIds: string[]) {
  const counts = new Map<string, number>();
  if (invoiceIds.length === 0) return counts;

  for (const batch of chunks(invoiceIds)) {
    const { data, error } = await admin
      .from("phif_invoice_items")
      .select("phif_invoice_id")
      .in("phif_invoice_id", batch);
    if (error) throw new Error(error.message);

    for (const row of data ?? []) {
      const id = (row as any).phif_invoice_id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

function toArchiveRow(row: any, count: number, cardMatches: Map<string, string>): PhifInvoiceArchiveRow {
  const card = row.insurance_card_number ?? null;
  const linkedPatientId = row.patient_id ?? (card ? cardMatches.get(card) ?? null : null);
  return {
    id: row.id,
    invoice_key: row.invoice_key,
    invoice_number: row.invoice_number ?? null,
    insurance_card_number: card,
    beneficiary_name: row.beneficiary_name ?? null,
    dispensing_date: row.dispensing_date ?? null,
    dispensing_time: row.dispensing_time ?? null,
    status: row.status ?? null,
    synced_at: row.synced_at,
    item_count: count,
    match_status: linkedPatientId ? "matched" : "not_matched",
    review_status: row.review_status ?? "pending",
    patient_id: linkedPatientId,
  };
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function diffDays(from: string, to: string) {
  const start = new Date(`${from}T00:00:00Z`).getTime();
  const end = new Date(`${to}T00:00:00Z`).getTime();
  return Math.round((end - start) / 86_400_000);
}

function daysUntil(date: string | null) {
  if (!date) return null;
  const today = new Date().toISOString().slice(0, 10);
  return diffDays(today, date);
}

function pickMetadataString(metadata: Record<string, unknown> | null | undefined, keys: string[]) {
  for (const key of keys) {
    const value = metadata?.[key];
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return null;
}

function normalizeIdentityPart(value: unknown) {
  if (value === undefined || value === null) return "";
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[ـ_\-]+/g, "");
}

export function phifMedicationIdentityKey(item: {
  phif_item_id?: string | null;
  active_ingredient?: string | null;
  strength?: string | null;
  brand?: string | null;
  metadata?: Record<string, unknown> | null;
}) {
  const dosageForm = pickMetadataString(item.metadata, ["dosage_form", "dosageForm", "form", "pharmaceuticalForm"]);
  const active = normalizeIdentityPart(item.active_ingredient);
  const strength = normalizeIdentityPart(item.strength);
  const form = normalizeIdentityPart(dosageForm);
  if (active && strength) return ["medication", active, strength, form].join("|");
  if (item.phif_item_id) return `uncertain-phif:${normalizeIdentityPart(item.phif_item_id)}`;
  return [
    "uncertain",
    active,
    strength,
    form,
    normalizeIdentityPart(item.brand),
  ].join("|");
}

export function buildPhifMedicationProfileFromRows(
  invoices: any[],
  items: any[],
  manualTransactions: any[] = [],
  followUps: MedicationFollowUp[] = [],
): PhifMedicationProfile {
  const invoicesById = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const grouped = new Map<string, { sample: any; movements: PhifMedicationProfileMovement[]; reasons: Set<string>; phifItemIds: Set<string> }>();

  for (const item of items) {
    const invoice = invoicesById.get(item.phif_invoice_id);
    if (!invoice) continue;
    const key = phifMedicationIdentityKey(item);
    const group = grouped.get(key) ?? { sample: item, movements: [], reasons: new Set<string>(), phifItemIds: new Set<string>() };
    if (!item.phif_item_id) group.reasons.add("مطابقة الصنف مشتقة من البيانات المتاحة وتحتاج مراجعة عند التشابه");
    if (!item.active_ingredient || !item.strength) group.reasons.add("بيانات المادة الفعالة أو التركيز غير مكتملة");
    if (item.phif_item_id) group.phifItemIds.add(String(item.phif_item_id));
    group.movements.push({
      invoice_id: invoice.id,
      invoice_key: invoice.invoice_key,
      invoice_number: invoice.invoice_number ?? null,
      dispensing_date: invoice.dispensing_date ?? null,
      status: invoice.status ?? null,
      quantity: item.quantity ?? null,
      active_ingredient: item.active_ingredient ?? null,
      strength: item.strength ?? null,
      brand: item.brand ?? null,
      phif_item_id: item.phif_item_id ?? null,
      supplier: item.supplier ?? null,
      source_classification: item.source_classification ?? null,
    });
    grouped.set(key, group);
  }

  const profileItems = [...grouped.entries()].map(([identity_key, group]) => {
    if (group.phifItemIds.size > 1) group.reasons.add("معرفات PHIF متعددة لنفس الصنف وتحتاج مراجعة");
    const movements = group.movements.sort((a, b) => String(a.dispensing_date ?? "").localeCompare(String(b.dispensing_date ?? "")));
    for (let index = 1; index < movements.length; index++) {
      const prev = movements[index - 1].dispensing_date;
      const current = movements[index].dispensing_date;
      if (prev && current && diffDays(prev, current) < 28) {
        group.reasons.add("تكرار نفس الصنف خلال أقل من 28 يومًا يحتاج مراجعة");
      }
    }
    const dated = movements.filter((movement) => movement.dispensing_date);
    const latest = dated[dated.length - 1] ?? movements[movements.length - 1] ?? null;
    const latestDate = latest?.dispensing_date ?? null;
    const nextDue = latestDate ? addDays(latestDate, 28) : null;
    const dosageForm = pickMetadataString(group.sample.metadata, ["dosage_form", "dosageForm", "form", "pharmaceuticalForm"]);
    return {
      identity_key,
      ...medicationFollowUpState(identity_key, movements.map((movement) => movement.invoice_id), followUps),
      brand: group.sample.brand ?? null,
      active_ingredient: group.sample.active_ingredient ?? null,
      strength: group.sample.strength ?? null,
      dosage_form: dosageForm,
      latest_quantity: latest?.quantity ?? null,
      total_quantity: movements.reduce((sum, movement) => sum + (movement.quantity ?? 0), 0),
      latest_dispensing_date: latestDate,
      next_due_date: nextDue,
      days_until_due: daysUntil(nextDue),
      needs_review: group.reasons.size > 0,
      review_reasons: [...group.reasons],
      movements: movements.sort((a, b) => String(b.dispensing_date ?? "").localeCompare(String(a.dispensing_date ?? ""))),
    } satisfies PhifMedicationProfileItem;
  });

  profileItems.sort((a, b) => String(a.next_due_date ?? "9999-12-31").localeCompare(String(b.next_due_date ?? "9999-12-31")));
  const activeItems = profileItems.filter((item) => item.follow_up_status !== "stopped");
  const nearestDueDate = activeItems.find((item) => item.next_due_date)?.next_due_date ?? null;
  const nearestDueItems = nearestDueDate
    ? activeItems
        .filter((item) => item.next_due_date === nearestDueDate)
        .map((item) => medicationDisplayName(item) || "صنف PHIF")
    : [];

  const dueSummaries = buildPhifDueSummaries(profileItems);

  return {
    items: profileItems,
    nearest_due_date: nearestDueDate,
    nearest_due_items: nearestDueItems,
    nearest_due_item_count: nearestDueItems.length,
    due_summaries: dueSummaries,
    reconciliation: buildPhifManualReconciliation(invoices, manualTransactions),
  };
}

export function buildPhifDueSummaries(items: { next_due_date?: string | null; follow_up_status?: "active" | "stopped" }[]): PhifDueSummary[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.next_due_date || item.follow_up_status === "stopped") continue;
    counts.set(item.next_due_date, (counts.get(item.next_due_date) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([next_due_date, item_count]) => ({
      next_due_date,
      item_count,
      days_until_due: daysUntil(next_due_date),
    }));
}

function medicationDisplayName(item: { active_ingredient?: string | null; strength?: string | null }) {
  return [item.active_ingredient, item.strength].filter(Boolean).join(" ").trim();
}

function dateOnly(value: string | null | undefined) {
  return value ? String(value).slice(0, 10) : null;
}

export function buildPhifManualReconciliation(invoices: any[], manualTransactions: any[]): PhifDispensingReconciliationRow[] {
  const rows: PhifDispensingReconciliationRow[] = [];
  const manualByDate = new Map<string, any[]>();
  const invoiceByDate = new Map<string, any[]>();

  for (const tx of manualTransactions) {
    const date = dateOnly(tx.dispensing_date);
    if (!date || tx.is_cancelled) continue;
    manualByDate.set(date, [...(manualByDate.get(date) ?? []), tx]);
  }
  for (const invoice of invoices) {
    const date = dateOnly(invoice.dispensing_date);
    if (!date) continue;
    invoiceByDate.set(date, [...(invoiceByDate.get(date) ?? []), invoice]);
  }

  const usedManual = new Set<string>();
  const usedInvoices = new Set<string>();
  for (const invoice of invoices) {
    const invoiceDate = dateOnly(invoice.dispensing_date);
    if (!invoiceDate) continue;
    const sameDay = manualByDate.get(invoiceDate) ?? [];
    if (sameDay.length === 1 && (invoiceByDate.get(invoiceDate) ?? []).length === 1) {
      const tx = sameDay[0];
      usedManual.add(tx.id);
      usedInvoices.add(invoice.id);
      rows.push({
        kind: "manual_matches_phif",
        manual_transaction_id: tx.id,
        manual_date: dateOnly(tx.dispensing_date),
        manual_type: tx.transaction_type ?? null,
        phif_invoice_id: invoice.id,
        phif_invoice_number: invoice.invoice_number ?? null,
        phif_date: invoiceDate,
        reason: "تاريخ واحد وحركة يدوية واحدة وفاتورة PHIF واحدة",
      });
      continue;
    }
    if (sameDay.length > 1 || (invoiceByDate.get(invoiceDate) ?? []).length > 1) {
      rows.push({
        kind: "ambiguous",
        manual_transaction_id: null,
        manual_date: invoiceDate,
        manual_type: null,
        phif_invoice_id: invoice.id,
        phif_invoice_number: invoice.invoice_number ?? null,
        phif_date: invoiceDate,
        reason: "توجد عدة حركات أو فواتير في نفس التاريخ وتحتاج مراجعة",
      });
      usedInvoices.add(invoice.id);
    }
  }

  for (const invoice of invoices) {
    if (usedInvoices.has(invoice.id)) continue;
    const invoiceDate = dateOnly(invoice.dispensing_date);
    const nearManual = manualTransactions.find((tx) => {
      const manualDate = dateOnly(tx.dispensing_date);
      return !tx.is_cancelled && manualDate && invoiceDate && Math.abs(diffDays(manualDate, invoiceDate)) <= 3;
    });
    if (nearManual) {
      usedManual.add(nearManual.id);
      rows.push({
        kind: "date_mismatch",
        manual_transaction_id: nearManual.id,
        manual_date: dateOnly(nearManual.dispensing_date),
        manual_type: nearManual.transaction_type ?? null,
        phif_invoice_id: invoice.id,
        phif_invoice_number: invoice.invoice_number ?? null,
        phif_date: invoiceDate,
        reason: "تاريخ الصرف اليدوي قريب لكنه لا يطابق تاريخ PHIF",
      });
    } else {
      rows.push({
        kind: "phif_without_manual",
        manual_transaction_id: null,
        manual_date: null,
        manual_type: null,
        phif_invoice_id: invoice.id,
        phif_invoice_number: invoice.invoice_number ?? null,
        phif_date: invoiceDate,
        reason: "فاتورة PHIF محفوظة ولا توجد حركة يدوية مقابلة واضحة",
      });
    }
  }

  for (const tx of manualTransactions) {
    if (tx.is_cancelled || usedManual.has(tx.id)) continue;
    rows.push({
      kind: "manual_without_phif",
      manual_transaction_id: tx.id,
      manual_date: dateOnly(tx.dispensing_date),
      manual_type: tx.transaction_type ?? null,
      phif_invoice_id: null,
      phif_invoice_number: null,
      phif_date: null,
      reason: "حركة يدوية لا توجد لها فاتورة PHIF مقابلة واضحة",
    });
  }

  return rows;
}

export const getPhifInvoiceArchiveStats = createServerFn({ method: "GET" }).handler(async () => {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
  const { count, error } = await (supabaseAdmin as any)
    .from("phif_invoices")
    .select("id", { count: "exact", head: true })
    .eq("pharmacy_id", pharmacy_id);
  if (error) throw new Error(error.message);
  return { total: count ?? 0 };
});

export const listPhifInvoices = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => listSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    const search = normalizeSearch(data.search);

    let query = db
      .from("phif_invoices")
      .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
      .eq("pharmacy_id", pharmacy_id)
      .order("dispensing_date", { ascending: false, nullsFirst: false })
      .order("synced_at", { ascending: false })
      .limit(500);

    if (data.dateFrom) query = query.gte("dispensing_date", data.dateFrom);
    if (data.dateTo) query = query.lte("dispensing_date", data.dateTo);
    if (search) {
      const term = search.replace(/[%_]/g, "\\$&");
      query = query.or(
        `insurance_card_number.ilike.%${term}%,beneficiary_name.ilike.%${term}%,invoice_number.ilike.%${term}%,invoice_key.ilike.%${term}%`,
      );
    }

    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);

    const ids = (rows ?? []).map((row: any) => row.id);
    const [counts, cardMatches] = await Promise.all([
      itemCounts(db, ids),
      accessiblePatientsByCard(db, pharmacy_id, (rows ?? []).map((row: any) => row.insurance_card_number ?? null)),
    ]);

    return {
      rows: (rows ?? []).map((row: any) => toArchiveRow(row, counts.get(row.id) ?? 0, cardMatches)),
      total: rows?.length ?? 0,
    };
  });

export const getPhifInvoiceDetail = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => detailSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;

    const { data: invoice, error } = await db
      .from("phif_invoices")
      .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, metadata, patient_id, review_status")
      .eq("id", data.id)
      .eq("pharmacy_id", pharmacy_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!invoice) throw new Error("PHIF invoice was not found");

    const { data: items, error: itemError } = await db
      .from("phif_invoice_items")
      .select("id, phif_item_id, active_ingredient, strength, brand, quantity, supplier, source_classification, phif_financial_fields, metadata, created_at")
      .eq("phif_invoice_id", invoice.id)
      .order("created_at", { ascending: true });
    if (itemError) throw new Error(itemError.message);

    const cardMatches = await accessiblePatientsByCard(db, pharmacy_id, [invoice.insurance_card_number ?? null]);
    return {
      ...toArchiveRow(invoice, items?.length ?? 0, cardMatches),
      metadata: invoice.metadata ?? {},
      items: (items ?? []).map((item: any) => ({
        ...item,
        phif_financial_fields: item.phif_financial_fields ?? {},
        metadata: item.metadata ?? {},
      })),
    } satisfies PhifInvoiceArchiveDetail;
  });

async function rowsForReviewCard(admin: any, pharmacyId: string, card: string) {
  const { data, error } = await admin
    .from("phif_invoices")
    .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
    .eq("pharmacy_id", pharmacyId)
    .eq("insurance_card_number", card)
    .order("dispensing_date", { ascending: false, nullsFirst: false })
    .order("synced_at", { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function pendingReviewRows(admin: any, pharmacyId: string, includeRejected: boolean) {
  let query = admin
    .from("phif_invoices")
    .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
    .eq("pharmacy_id", pharmacyId)
    .not("insurance_card_number", "is", null)
    .is("patient_id", null)
    .order("synced_at", { ascending: false })
    .limit(1000);
  query = includeRejected
    ? query.in("review_status", ["pending", "rejected"])
    : query.eq("review_status", "pending");
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

function groupReviewCases(rows: any[], counts: Map<string, number>, cardMatches: Map<string, string>, search: string) {
  const q = search.toLowerCase();
  const groups = new Map<string, any[]>();
  for (const row of rows) {
    const card = row.insurance_card_number;
    if (!card || cardMatches.has(card)) continue;
    if (q) {
      const haystack = `${card} ${row.beneficiary_name ?? ""} ${row.invoice_number ?? ""} ${row.invoice_key ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) continue;
    }
    groups.set(card, [...(groups.get(card) ?? []), row]);
  }

  return [...groups.entries()].map(([card, invoices]) => {
    const archiveRows = invoices.map((row) => toArchiveRow(row, counts.get(row.id) ?? 0, cardMatches));
    return {
      insurance_card_number: card,
      beneficiary_name: invoices.find((row) => row.beneficiary_name)?.beneficiary_name ?? null,
      invoice_count: invoices.length,
      latest_dispensing_date: invoices[0]?.dispensing_date ?? null,
      latest_synced_at: invoices[0]?.synced_at ?? null,
      review_status: invoices.some((row) => row.review_status === "pending") ? "pending" : "rejected",
      invoices: archiveRows,
    } satisfies PhifInvoiceReviewCase;
  });
}

export const listPhifReviewCases = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => reviewListSchema.parse(d ?? {}))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    const rows = await pendingReviewRows(db, pharmacy_id, data.includeRejected === true);
    const ids = rows.map((row: any) => row.id);
    const cards = rows.map((row: any) => row.insurance_card_number ?? null);
    const [counts, cardMatches] = await Promise.all([
      itemCounts(db, ids),
      accessiblePatientsByCard(db, pharmacy_id, cards),
    ]);
    const cases = groupReviewCases(rows, counts, cardMatches, normalizeSearch(data.search));
    return {
      cases,
      total: cases.length,
      invoice_count: cases.reduce((sum, reviewCase) => sum + reviewCase.invoice_count, 0),
    };
  });

export const searchPhifLinkPatients = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => z.object({ search: z.string().trim().min(1).max(120) }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    const term = data.search.replace(/[%_]/g, "\\$&");
    const { data: rows, error } = await db
      .from("patients")
      .select("id, patient_name, insurance_card_number, phone")
      .or(`patient_name.ilike.%${term}%,insurance_card_number.ilike.%${term}%,phone.ilike.%${term}%`)
      .limit(30);
    if (error) throw new Error(error.message);
    const { served, anyTx, excluded, accessTableEnforced } = await patientAccessSets(db, pharmacy_id);
    const byId = new Map<string, any>();
    for (const patient of rows ?? []) byId.set(patient.id, patient);

    const { data: cardRows, error: cardError } = await db
      .from("patient_insurance_cards")
      .select("patient_id, card_number")
      .ilike("card_number", `%${term}%`)
      .limit(30);
    if (cardError) {
      if (!isMissingPatientCardsTable(cardError)) throw new Error(cardError.message);
    } else {
      const ids = [...new Set((cardRows ?? []).map((row: any) => row.patient_id).filter(Boolean))];
      if (ids.length > 0) {
        const { data: cardPatients, error: patientError } = await db
          .from("patients")
          .select("id, patient_name, insurance_card_number, phone")
          .in("id", ids);
        if (patientError) throw new Error(patientError.message);
        for (const patient of cardPatients ?? []) byId.set(patient.id, patient);
      }
    }

    return [...byId.values()].filter((patient: any) =>
      !excluded.has(patient.id)
      && (accessTableEnforced ? served.has(patient.id) : served.has(patient.id) || !anyTx.has(patient.id))
    );
  });

export const listPatientInsuranceCards = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => patientInvoicesSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patientId))) {
      throw new Error("Patient not found");
    }
    const { data: patient, error } = await db
      .from("patients")
      .select("id, insurance_card_number")
      .eq("id", data.patientId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!patient) throw new Error("Patient not found");
    return patientInsuranceCardRows(db, data.patientId, patient.insurance_card_number ?? null);
  });

export const addPatientInsuranceCard = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => addPatientCardSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patient_id))) {
      throw new Error("Patient not found");
    }
    await setCurrentPatientInsuranceCard(db, data.patient_id, data.insurance_card_number, "manual");
    return { ok: true as const };
  });

async function linkInvoicesForCard(admin: any, pharmacyId: string, card: string, patientId: string) {
  const { error } = await admin
    .from("phif_invoices")
    .update({
      patient_id: patientId,
      review_status: "linked",
      review_note: null,
      reviewed_at: new Date().toISOString(),
    })
    .eq("pharmacy_id", pharmacyId)
    .eq("insurance_card_number", card);
  if (error) throw new Error(error.message);
}

export const createPatientFromPhifInvoice = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => createPatientFromInvoiceSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { normalizeArabicName } = await import("@/lib/name-normalize");
    const { authorizePatientForSessionPharmacy, ensurePatientPharmacyAccess } = await import("@/lib/pharmacy-isolation");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    const card = data.insurance_card_number.trim();
    const invoices = await rowsForReviewCard(db, pharmacy_id, card);
    if (invoices.length === 0) throw new Error("PHIF review case was not found");
    const existingOwner = await findGlobalPatientByCard(db, card);
    if (existingOwner.conflict) {
      return {
        ok: false as const,
        needs_review: true as const,
        message: "رقم البطاقة مرتبط ببيانات متعارضة ويحتاج مراجعة قبل الربط.",
      };
    }
    if (existingOwner.patient_id) {
      if (await authorizePatientForSessionPharmacy(db, pharmacy_id, existingOwner.patient_id)) {
        await linkInvoicesForCard(db, pharmacy_id, card, existingOwner.patient_id);
        return { ok: true as const, patient_id: existingOwner.patient_id as string, linked_invoices: invoices.length, matched: "existing" as const };
      }
      if (data.confirm_existing_patient !== true) {
        return {
          ok: false as const,
          needs_existing_patient_confirmation: true as const,
          message: "رقم البطاقة مسجل مسبقًا لهوية مستفيد موجودة. أكد إضافة هذه الهوية إلى صيدلية الترياق دون إنشاء مستفيد جديد.",
        };
      }
      const accessCreated = await ensurePatientPharmacyAccess(db, pharmacy_id, existingOwner.patient_id, "phif_review");
      if (!accessCreated) {
        throw new Error("جدول علاقة المستفيد بالصيدلية غير مطبق بعد. طبّق migration الخاص بـ patient_pharmacy_access أولًا.");
      }
      await linkInvoicesForCard(db, pharmacy_id, card, existingOwner.patient_id);
      return { ok: true as const, patient_id: existingOwner.patient_id as string, linked_invoices: invoices.length, matched: "existing_added_to_pharmacy" as const };
    }

    const { data: existing } = await db
      .from("patients")
      .select("id")
      .eq("insurance_card_number", card)
      .maybeSingle();
    if (existing?.id) throw new Error("يوجد مستفيد بنفس رقم البطاقة بالفعل");

    const name = data.patient_name?.trim() || invoices.find((row: any) => row.beneficiary_name)?.beneficiary_name || "مستفيد PHIF";
    const { assertNoPendingCardChange } = await import("./phif-card-change.server");
    await assertNoPendingCardChange(db, pharmacy_id, card, name);
    const { data: inserted, error } = await db
      .from("patients")
      .insert({
        patient_name: name,
        patient_name_normalized: normalizeArabicName(name),
        insurance_card_number: card,
        phone: data.phone?.trim() || null,
        address: data.address?.trim() || null,
      })
      .select("id")
      .single();
    if (error || !inserted) throw new Error(error?.message ?? "Failed to create patient");

    const accessCreated = await ensurePatientPharmacyAccess(db, pharmacy_id, inserted.id, "phif_review");
    if (!accessCreated) {
      await db.from("patients").delete().eq("id", inserted.id);
      throw new Error("جدول علاقة المستفيد بالصيدلية غير مطبق بعد. طبّق migration الخاص بـ patient_pharmacy_access أولًا.");
    }
    await setCurrentPatientInsuranceCard(db, inserted.id, card, "phif_review");
    await linkInvoicesForCard(db, pharmacy_id, card, inserted.id);
    return { ok: true as const, patient_id: inserted.id as string, linked_invoices: invoices.length };
  });

export const linkPhifInvoicesToPatient = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => linkExistingPatientSchema.parse(d))
  .handler(async ({ data }) => {
    const { cardReviewContext, registerCardReviews, resolveCardReview } = await import("./phif-card-change.functions");
    const { readCardPages } = await import("./phif-card-change.server");
    const context = await cardReviewContext();
    const { db, pharmacy_id } = context;
    const card = data.insurance_card_number.trim();
    if (data.fingerprint && data.confirm_card_mismatch) {
      // The RPC uses the saved patient_id, never a client-selected replacement.
      const { data: review, error } = await db.from("phif_card_change_reviews").select("patient_id")
        .eq("pharmacy_id", pharmacy_id).eq("card_number", card).maybeSingle();
      if (error || review?.patient_id !== data.patient_id) throw new Error("تغيرت بيانات المراجعة");
      return resolveCardReview(card, data.fingerprint, "approved");
    }
    const invoices = await readCardPages(() => db.from("phif_invoices")
      .select("id,insurance_card_number,beneficiary_name,dispensing_date,patient_id,review_status")
      .eq("pharmacy_id", pharmacy_id).eq("insurance_card_number", card));
    if (invoices.length === 0) throw new Error("PHIF review case was not found");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patient_id))) {
      throw new Error("Patient not found");
    }
    const { data: patient, error } = await db
      .from("patients")
      .select("id,patient_name,insurance_card_number,is_archived,review_status")
      .eq("id", data.patient_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!patient) throw new Error("Patient not found");
    const [review] = await registerCardReviews(context, [{ patient, card, invoices }]);
    if (!review) throw new Error("تغيرت البيانات؛ أعد تحميل المراجعة");
    return { ok: false as const, needs_confirmation: true as const, fingerprint: review.fingerprint,
      message: "أكد هوية المستفيد. تصبح البطاقة الجديدة حالية وتبقى القديمة محفوظة؛ البطاقة السابقة المعروفة لا تُعاد تفعيلها." };
  });

export const rejectPhifReviewCase = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => cardSchema.extend({ reason: z.string().trim().max(300).optional() }).parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const { error } = await (supabaseAdmin as any)
      .from("phif_invoices")
      .update({
        review_status: "rejected",
        review_note: data.reason?.trim() || null,
        reviewed_at: new Date().toISOString(),
      })
      .eq("pharmacy_id", pharmacy_id)
      .eq("insurance_card_number", data.insurance_card_number.trim())
      .is("patient_id", null);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const reopenPhifReviewCase = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => cardSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const { error } = await (supabaseAdmin as any)
      .from("phif_invoices")
      .update({
        review_status: "pending",
        review_note: null,
        reviewed_at: null,
      })
      .eq("pharmacy_id", pharmacy_id)
      .eq("insurance_card_number", data.insurance_card_number.trim())
      .eq("review_status", "rejected")
      .is("patient_id", null);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const listPatientPhifInvoices = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => patientInvoicesSchema.parse(d))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patientId))) return [];

    const { data: patient, error: patientError } = await db
      .from("patients")
      .select("id, insurance_card_number")
      .eq("id", data.patientId)
      .maybeSingle();
    if (patientError) throw new Error(patientError.message);
    if (!patient) return [];

    const cards = await patientInsuranceCards(db, data.patientId, patient.insurance_card_number);
    const rows = await phifInvoicesForPatientCards(db, pharmacy_id, data.patientId, cards, 200);
    const counts = await itemCounts(db, (rows ?? []).map((row: any) => row.id));
    const cardMatches = new Map(cards.map((card) => [card, data.patientId]));
    return (rows ?? []).map((row: any) => toArchiveRow(row, counts.get(row.id) ?? 0, cardMatches));
  });

export const getPatientPhifMedicationProfile = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => patientInvoicesSchema.parse(d))
  .handler(async ({ data }): Promise<PhifMedicationProfile> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    const { pharmacy_id } = await requireTiryaqPhifArchiveAccess();
    const db = supabaseAdmin as any;
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patientId))) {
      return { items: [], nearest_due_date: null, nearest_due_items: [], nearest_due_item_count: 0, due_summaries: [], reconciliation: [] } satisfies PhifMedicationProfile;
    }

    const { data: patient, error: patientError } = await db
      .from("patients")
      .select("id, insurance_card_number")
      .eq("id", data.patientId)
      .maybeSingle();
    if (patientError) throw new Error(patientError.message);
    if (!patient) return { items: [], nearest_due_date: null, nearest_due_items: [], nearest_due_item_count: 0, due_summaries: [], reconciliation: [] } satisfies PhifMedicationProfile;

    const cards = await patientInsuranceCards(db, data.patientId, patient.insurance_card_number);

    const { loadPatientCare } = await import("./patient-care.server");
    const { externalProfile } = await import("./patient-care.helpers");
    const care = await loadPatientCare(db, pharmacy_id, [data.patientId]);
    const externalEvent = care.forPatient(data.patientId).event;

    const [invoices, { data: manualTransactions, error: txError }] = await Promise.all([
      phifInvoicesForPatientCards(db, pharmacy_id, data.patientId, cards, 500),
      db
        .from("dispensing_transactions")
        .select("id, dispensing_date, transaction_type, items_dispensed, items_remaining, notes, is_cancelled")
        .eq("patient_id", data.patientId)
        .eq("pharmacy_id", pharmacy_id)
        .order("dispensing_date", { ascending: false })
        .limit(500),
    ]);
    if (txError) throw new Error(txError.message);

    const invoiceIds = (invoices ?? []).map((invoice: any) => invoice.id);
    if (invoiceIds.length === 0) {
      return externalProfile(buildPhifMedicationProfileFromRows([], [], manualTransactions ?? []), externalEvent);
    }

    const { loadPhifStatusItems } = await import("@/lib/reads.functions");
    const [items, followUps] = await Promise.all([
      loadPhifStatusItems(db, invoiceIds),
      loadMedicationFollowUps(db, pharmacy_id, [data.patientId]),
    ]);
    return { ...externalProfile(buildPhifMedicationProfileFromRows(invoices ?? [], items, manualTransactions ?? [], followUps.rows), externalEvent),
      follow_up_available: followUps.available };
  });

export const medicationFollowUpInput = z.object({
  patientId: z.string().uuid(),
  identityKey: z.string().trim().min(1).max(2000),
  isStopped: z.boolean(),
  reason: z.string().trim().max(500).optional(),
}).refine((value) => !value.isStopped || !!value.reason, { message: "أدخل سبب إيقاف متابعة الصنف", path: ["reason"] });

export const setPatientMedicationFollowUp = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => medicationFollowUpInput.parse(data))
  .handler(async ({ data }) => {
    const { requireTiryaqPermission } = await import("@/lib/user-management.functions");
    const { authorizePatientForSessionPharmacy } = await import("@/lib/pharmacy-isolation");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { pharmacy_id } = await requireTiryaqPermission("dispensing_write");
    const db = supabaseAdmin as any;
    if (!(await authorizePatientForSessionPharmacy(db, pharmacy_id, data.patientId))) {
      throw new Error("المستفيد غير متاح في الصيدلية الحالية");
    }
    const profile = await getPatientPhifMedicationProfile({ data: { patientId: data.patientId } });
    if (profile.follow_up_available !== true) throw new Error(FOLLOW_UP_MIGRATION_MESSAGE);
    const item = profile.items.find((item) => item.identity_key === data.identityKey);
    if (!item) throw new Error("الصنف غير موجود في ملف المستفيد");
    const { error } = await db.rpc("set_phif_medication_follow_up", {
      p_pharmacy_id: pharmacy_id,
      p_patient_id: data.patientId,
      p_identity_key: item.identity_key,
      p_is_stopped: data.isStopped,
      p_reason: data.reason ?? null,
      p_invoice_ids: [...new Set(item.movements.map((movement) => movement.invoice_id))],
    });
    if (error) {
      if (["PGRST202", "PGRST205", "42P01"].includes(error.code)) throw new Error(FOLLOW_UP_MIGRATION_MESSAGE);
      throw new Error("تعذر حفظ حالة متابعة الصنف. لم يتم تأكيد التغيير، حاول مجددًا.");
    }
    return { ok: true as const };
  });
