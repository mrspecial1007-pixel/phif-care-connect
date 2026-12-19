/**
 * P0 security remediation: pharmacy-session-guarded server reads.
 *
 * Rule enforced here:
 *   Browser -> server function -> requirePharmacySession()
 *           -> resource authorization predicate -> database
 *           -> minimum required response -> Browser
 *
 * Authorization predicate for patient-scoped reads:
 *   SERVED_BY(session.pharmacy_id, patient_id) :=
 *     EXISTS (SELECT 1 FROM dispensing_transactions t
 *              WHERE t.patient_id = patient_id
 *                AND t.pharmacy_id = session.pharmacy_id)
 *   plus UNSERVED(patient_id) := no dispensing transaction exists at all
 *   (a newly registered beneficiary belongs to no pharmacy yet; without this
 *   the beneficiary would disappear right after creation).
 *
 * Unauthorized patient lookups return not_found so existence is not confirmed.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authorizePatientForSessionPharmacy, patientAccessSetsForSession, TIRYAQ_PHARMACY_NAME } from "@/lib/pharmacy-isolation";
import { buildPhifMedicationProfileFromRows, phifMedicationIdentityKey } from "@/lib/phif-invoices.functions";
import { buildPreparationItems, preparationIdentityContext, type PreparationItem } from "@/lib/phif-preparation-list.helpers";
import { loadMedicationFollowUps } from "@/lib/phif-medication-follow-up";
import { loadPatientCare } from "./patient-care.server";
import { externalProfile, externalTracks, externalHistory } from "./patient-care.helpers";

const idSchema = z.object({ id: z.string().uuid() });

async function ctx() {
  const { requirePharmacySession } = await import("@/lib/pharmacy-session.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { pharmacy_id, pharmacy_name } = await requirePharmacySession();
  return { pharmacy_id, pharmacy_name, admin: supabaseAdmin };
}

/**
 * Returns { served, anyTx } sets over all patients.
 * Paged: PostgREST caps a single response at 1000 rows, so an unpaged scan
 * would silently under-report and leak other pharmacies' beneficiaries.
 */
async function authorizePatient(admin: any, pharmacyId: string, patientId: string) {
  return authorizePatientForSessionPharmacy(admin, pharmacyId, patientId);
}

function dateOnly(value: string | null | undefined) {
  return value ? String(value).slice(0, 10) : null;
}

function compareDates(a: string | null | undefined, b: string | null | undefined) {
  if (!a) return b ? -1 : 0;
  if (!b) return 1;
  return dateOnly(a)!.localeCompare(dateOnly(b)!);
}

export function mergeDueTracks(manualTracks: any[] = [], phifDueSummaries: any[] = []) {
  const byDate = new Map<string, any>();
  for (const track of manualTracks ?? []) {
    if (!track?.next_due_date) continue;
    byDate.set(track.next_due_date, { ...track, source: "manual" });
  }
  for (const summary of phifDueSummaries ?? []) {
    if (!summary?.next_due_date) continue;
    const existing = byDate.get(summary.next_due_date);
    if (existing) {
      byDate.set(summary.next_due_date, {
        ...existing,
        source: existing.source === "manual" ? "manual+phif" : existing.source,
        phif_item_count: summary.item_count,
      });
    } else {
      byDate.set(summary.next_due_date, {
        id: `phif:${summary.next_due_date}`,
        next_due_date: summary.next_due_date,
        remaining_days: summary.days_until_due,
        status: "PHIF",
        source: "phif",
        phif_item_count: summary.item_count,
      });
    }
  }
  return [...byDate.values()].sort((a, b) => String(a.next_due_date).localeCompare(String(b.next_due_date)));
}

export function phifDueSummariesToTracks(phifDueSummaries: any[] = []) {
  return (phifDueSummaries ?? [])
    .filter((summary) => summary?.next_due_date)
    .map((summary) => ({
      id: `phif:${summary.next_due_date}`,
      next_due_date: summary.next_due_date,
      remaining_days: summary.days_until_due,
      status: "PHIF",
      source: "phif",
      phif_item_count: summary.item_count,
    }))
    .sort((a, b) => String(a.next_due_date).localeCompare(String(b.next_due_date)));
}

export function pickDisplayDueTrack(tracks: any[] = []) {
  return tracks.find((track) => typeof track.remaining_days === "number" && track.remaining_days >= -2)
    ?? tracks[0]
    ?? null;
}

export function buildPhifHistoryRows(profile: any, pharmacyId: string, pharmacyName: string) {
  const phifRowsByInvoice = new Map<string, any>();
  for (const item of profile?.items ?? []) {
    for (const movement of item.movements ?? []) {
      const existing = phifRowsByInvoice.get(movement.invoice_id) ?? {
        id: `phif:${movement.invoice_id}`,
        source: "phif",
        dispensing_date: movement.dispensing_date ? `${movement.dispensing_date}T12:00:00Z` : null,
        transaction_type: "PHIF",
        items_dispensed: 0,
        items_remaining: null,
        notes: "",
        pharmacy_id: pharmacyId,
        cycle_id: null,
        is_cancelled: false,
        cancellation_reason: null,
        invoice_id: movement.invoice_id,
        invoice_number: movement.invoice_number,
        invoice_key: movement.invoice_key,
        phif_items: [],
        reconciliation_status: profile.reconciliation?.some((row: any) => row.kind === "ambiguous" && row.phif_invoice_id === movement.invoice_id)
          ? "needs_review"
          : "phif",
        pharmacies: { name: pharmacyName },
      };
      existing.phif_items.push({
        name: [movement.active_ingredient, movement.strength, movement.brand].filter(Boolean).join(" - "),
        quantity: movement.quantity,
        source_classification: movement.source_classification,
      });
      existing.items_dispensed = existing.phif_items.length;
      existing.notes = existing.phif_items.map((phifItem: any) => `${phifItem.name}${phifItem.quantity ? ` (${phifItem.quantity})` : ""}`).join("، ");
      phifRowsByInvoice.set(movement.invoice_id, existing);
    }
  }
  return [...phifRowsByInvoice.values()];
}

function resetManualOperationalStatus(row: any) {
  return {
    ...row,
    current_cycle_id: null,
    current_cycle_status: null,
    current_cycle_started_at: null,
    next_due_date: null,
    remaining_days: null,
    active_tracks_count: 0,
    active_tracks: [],
    tracks: [],
    last_dispensing_date: null,
    last_pharmacy_id: null,
    last_pharmacy_name: null,
    phif_due_summaries: [],
    phif_nearest_due_item_count: 0,
  };
}

async function loadPatientPhifProfile(admin: any, pharmacyId: string, patientId: string, insuranceCardNumber?: string | null, manualTransactions: any[] = []) {
  const care = await loadPatientCare(admin, pharmacyId, [patientId]);
  const event = care.forPatient(patientId).event;
  const cards = await loadPatientInsuranceCards(admin, patientId, insuranceCardNumber);
  const invoicesById = new Map<string, any>();
  const byPatient = await admin
    .from("phif_invoices")
    .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
    .eq("pharmacy_id", pharmacyId)
    .eq("patient_id", patientId)
    .order("dispensing_date", { ascending: false, nullsFirst: false })
    .limit(500);
  if (byPatient.error) throw new Error(byPatient.error.message);
  for (const invoice of byPatient.data ?? []) invoicesById.set(invoice.id, invoice);

  if (cards.length > 0) {
    const byCard = await admin
      .from("phif_invoices")
      .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, patient_id, review_status")
      .eq("pharmacy_id", pharmacyId)
      .in("insurance_card_number", cards)
      .order("dispensing_date", { ascending: false, nullsFirst: false })
      .limit(500);
    if (byCard.error) throw new Error(byCard.error.message);
    for (const invoice of byCard.data ?? []) invoicesById.set(invoice.id, invoice);
  }

  const invoices = [...invoicesById.values()];
  const invoiceIds = (invoices ?? []).map((invoice: any) => invoice.id);
  if (invoiceIds.length === 0) return externalProfile(buildPhifMedicationProfileFromRows([], [], manualTransactions), event);

  const [items, followUps] = await Promise.all([
    loadPhifStatusItems(admin, invoiceIds),
    loadMedicationFollowUps(admin, pharmacyId, [patientId]),
  ]);

  return externalProfile(buildPhifMedicationProfileFromRows(invoices ?? [], items, manualTransactions, followUps.rows), event);
}

async function loadPatientInsuranceCards(admin: any, patientId: string, currentCard?: string | null) {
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

async function loadPatientInsuranceCardsByIds(admin: any, patients: { id: string; card: string | null }[]) {
  const byPatient = new Map<string, Set<string>>();
  for (const patient of patients) {
    byPatient.set(patient.id, new Set(patient.card ? [patient.card] : []));
  }
  const ids = patients.map((patient) => patient.id);
  if (ids.length === 0) return byPatient;
  for (let index = 0; index < ids.length; index += 100) {
    const batch = ids.slice(index, index + 100);
    for (let from = 0; ;) {
      const { data, error } = await admin
        .from("patient_insurance_cards")
        .select("patient_id, card_number")
        .in("patient_id", batch).order("id").range(from, from + 999);
      if (error) throw new Error("تعذر قراءة البطاقات السابقة للمستفيدين");
      for (const row of data ?? []) {
        if (row.patient_id && row.card_number) byPatient.get(row.patient_id)?.add(row.card_number);
      }
      if (!data?.length) break;
      from += data.length;
    }
  }
  return byPatient;
}

/** Invoice IDs must come from the session-pharmacy-scoped invoice read. */
export async function loadPhifStatusItems(admin: any, invoiceIds: string[], preparation = true) {
  if (invoiceIds.length > 100) {
    const result: any[] = [];
    for (let start = 0; start < invoiceIds.length; start += 400) {
      const batches = [];
      for (let offset = start; offset < Math.min(start + 400, invoiceIds.length); offset += 100) {
        batches.push(loadPhifStatusItems(admin, invoiceIds.slice(offset, offset + 100), preparation));
      }
      result.push(...(await Promise.all(batches)).flat());
    }
    return result;
  }
  const items: any[] = [];
  for (let index = 0; index < invoiceIds.length; index += 100) {
    const batch = invoiceIds.slice(index, index + 100);
    let from = 0;
    const seen = new Set<string>();
    let knownTotal: number | null = null;
    for (;;) {
      let page: any[] = [];
      let total: number | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const { data, error, count } = await admin
            .from("phif_invoice_items")
            .select(preparation
              ? "id, phif_invoice_id, phif_item_id, active_ingredient, strength, brand, quantity, supplier, source_classification, phif_financial_fields, metadata, created_at"
              : "id,phif_invoice_id,phif_item_id,active_ingredient,strength,brand,quantity,supplier,source_classification,dosage_form:metadata->dosage_form,dosageForm:metadata->dosageForm,form:metadata->form,pharmaceuticalForm:metadata->pharmaceuticalForm",
              from === 0 ? { count: "exact" } : {})
            .in("phif_invoice_id", batch)
            .order("id", { ascending: true })
            .range(from, from + 999);
          if (error) throw new Error(error.message);
          page = preparation ? data ?? [] : (data ?? []).map((row: any) => ({ ...row, metadata: {
            dosage_form: row.dosage_form, dosageForm: row.dosageForm, form: row.form, pharmaceuticalForm: row.pharmaceuticalForm,
          } }));
          if (from === 0) knownTotal = count ?? null;
          total = knownTotal;
          break;
        } catch (error) {
          if (attempt === 2 || !/fetch failed|network|timeout/i.test(String(error))) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        }
      }
      if (page.length === 0) {
        if (total !== null && from < total) throw new Error("Incomplete PHIF item read");
        break;
      }
      for (const item of page) {
        if (!item.id || seen.has(item.id)) throw new Error("Unstable PHIF item pagination");
        seen.add(item.id);
      }
      items.push(...page);
      from += page.length;
      if (total !== null && from >= total) break;
    }
  }
  return items;
}

type StatusPhifProfile = ReturnType<typeof buildPhifMedicationProfileFromRows> & {
  preparation_items: PreparationItem[]; preparation_issue: string | null;
};

async function loadPhifStatusProfiles(admin: any, pharmacyId: string, rows: any[], care: Awaited<ReturnType<typeof loadPatientCare>>,
  cardsByPatient: Map<string, Set<string>>, preparation = true) {
  const patients = rows.map((row) => ({
    id: row.patient_id,
    card: row.insurance_card_number ?? null,
  }));
  const patientIds = new Set(patients.map((patient) => patient.id));
  const cardOwner = new Map<string, string>();
  for (const [patientId, cards] of cardsByPatient) {
    for (const card of cards) cardOwner.set(card, patientId);
  }
  const cards = new Set(cardOwner.keys());
  if (patientIds.size === 0 && cards.size === 0) return new Map<string, StatusPhifProfile>();

  const invoices: any[] = [];
  const PAGE = 1000;
  for (let from = 0; ;) {
    const { data, error } = await admin
      .from("phif_invoices")
      .select("id,invoice_key,invoice_number,insurance_card_number,dispensing_date,status,patient_id")
      .eq("pharmacy_id", pharmacyId)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const page = data ?? [];
    invoices.push(...page.filter((invoice: any) => patientIds.has(invoice.patient_id) || (invoice.insurance_card_number && cards.has(invoice.insurance_card_number))));
    if (!page.length) break;
    from += page.length;
  }

  const invoiceIds = invoices.map((invoice) => invoice.id);
  const [items, followUps] = await Promise.all([
    loadPhifStatusItems(admin, invoiceIds, preparation),
    loadMedicationFollowUps(admin, pharmacyId, patients.map((patient) => patient.id)),
  ]);

  const byPatient = new Map<string, { invoices: any[]; items: any[] }>();
  for (const patient of patients) byPatient.set(patient.id, { invoices: [], items: [] });
  const ownerByInvoice = new Map<string, string>();
  for (const invoice of invoices) {
    const ownerId = invoice.patient_id && patientIds.has(invoice.patient_id)
      ? invoice.patient_id
      : invoice.insurance_card_number
      ? cardOwner.get(invoice.insurance_card_number)
      : null;
    if (!ownerId) continue;
    byPatient.get(ownerId)?.invoices.push(invoice);
    ownerByInvoice.set(invoice.id, ownerId);
  }
  for (const item of items) {
    const ownerId = ownerByInvoice.get(item.phif_invoice_id);
    if (ownerId) byPatient.get(ownerId)?.items.push(item);
  }

  const settings: any[] = [];
  let preparationIssue: string | null = null;
  for (let from = 0; preparation;) {
    const { data, error } = await admin.from("phif_report_box_settings")
      .select("pharmacy_id,item_identity,units_per_box,base_unit,supplier_quantity_unit,supplier_unit_exceptions")
      .eq("pharmacy_id", pharmacyId).order("item_identity", { ascending: true }).range(from, from + 999);
    if (error) { preparationIssue = "تعذر قراءة تعريفات العبوات؛ تُعرض فقط التحويلات المثبتة في بيانات الفواتير"; break; }
    settings.push(...(data ?? []));
    if (!data?.length) break;
    from += data.length;
  }
  const profiles = new Map<string, StatusPhifProfile>();
  const preparationSettings = preparationIssue ? [] : settings;
  const preparationContext = preparation ? preparationIdentityContext(items, pharmacyId, preparationSettings) : undefined;
  const followUpsByPatient = new Map<string, typeof followUps.rows>();
  for (const row of followUps.rows) {
    const group = followUpsByPatient.get(row.patient_id) ?? [];
    group.push(row); followUpsByPatient.set(row.patient_id, group);
  }
  for (const [patientId, group] of byPatient) {
    const profile = externalProfile(buildPhifMedicationProfileFromRows(group.invoices, group.items, [], followUpsByPatient.get(patientId) ?? []), care.forPatient(patientId).event);
    profiles.set(patientId, { ...profile, preparation_items: preparation ? buildPreparationItems(profile.items, group.items,
      phifMedicationIdentityKey, pharmacyId, preparationSettings, group.invoices, preparationContext) : [], preparation_issue: preparationIssue });
  }
  return profiles;
}

export const listPatientStatuses = createServerFn({ method: "GET" }).handler(async () => {
  const { pharmacy_id, pharmacy_name, admin } = await ctx();
  return loadPatientStatusesForPharmacy(admin, pharmacy_id, pharmacy_name);
});

/** Server internal entry point shared by authenticated reads and the notification scheduler. */
export async function loadPatientStatusesForPharmacy(admin: any, pharmacy_id: string, pharmacy_name: string, options: { preparation?: boolean } = {}) {
  const { served, anyTx, excluded, accessTableEnforced } = await patientAccessSetsForSession(admin, pharmacy_id);
  const rows: any[] = [];
  const PAGE = 1000;
  // Push the established access set into the view read; retain the legacy
  // unserved-patient predicate when the access table is unavailable.
  const allowed = [...served].filter(id => !excluded.has(id));
  const batches: (string[] | null)[] = accessTableEnforced
    ? Array.from({ length: Math.ceil(allowed.length / 100) }, (_, i) => allowed.slice(i * 100, i * 100 + 100))
    : [null];
  for (const batch of batches) {
    for (let from = 0; ;) {
      let query = admin
        .from("v_patient_status")
        .select("patient_id,patient_name,insurance_card_number,national_id,phone,review_status,is_favorite,is_archived,is_follow_up_suspended,follow_up_suspension_reason,current_cycle_id,current_cycle_status,current_cycle_started_at,next_due_date,remaining_days,active_tracks_count,tracks,last_pharmacy_id,last_pharmacy_name,last_dispensing_date,pharmacy_count,is_shared");
      if (batch) query = query.in("patient_id", batch);
      const { data, error } = await query.order("patient_id")
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const page = data ?? [];
      rows.push(...page);
      if (!page.length) break;
      from += page.length;
    }
  }
  rows.sort((a, b) => a.patient_id.localeCompare(b.patient_id));
  const filtered = rows.filter((r: any) =>
    !excluded.has(r.patient_id)
    && (accessTableEnforced ? served.has(r.patient_id) : served.has(r.patient_id) || !anyTx.has(r.patient_id))
  );
  const [care, cardsByPatient] = await Promise.all([
    loadPatientCare(admin, pharmacy_id, filtered.map((r: any) => r.patient_id), { summary: true }),
    pharmacy_name === TIRYAQ_PHARMACY_NAME
      ? loadPatientInsuranceCardsByIds(admin, filtered.map((row: any) => ({ id: row.patient_id, card: row.insurance_card_number ?? null })))
      : Promise.resolve(new Map<string, Set<string>>()),
  ]);
  const withCare = (row: any) => {
    const supplement = care.forPatient(row.patient_id);
    const tracks = externalTracks(row.tracks ?? row.active_tracks ?? [], supplement.event);
    const nearest = pickDisplayDueTrack(tracks);
    return { ...row, special_treatments_count: supplement.special_treatments_count, patient_care_available: care.available,
      ...(supplement.event ? { tracks, active_tracks: tracks, active_tracks_count: tracks.length,
        next_due_date: nearest?.next_due_date ?? null, remaining_days: nearest?.remaining_days ?? null,
        external_dispensing_date: supplement.event.dispensing_date } : {}) };
  };
  if (pharmacy_name !== TIRYAQ_PHARMACY_NAME) return filtered.map(withCare);

  const phifProfiles = await loadPhifStatusProfiles(admin, pharmacy_id, filtered, care, cardsByPatient, options.preparation !== false);
  return filtered.map((row: any) => {
    const insurance_cards = [...(cardsByPatient.get(row.patient_id) ?? new Set<string>())].map((card) => ({
      card_number: card,
      status: card === row.insurance_card_number ? "current" : "previous",
    }));
    const profile = phifProfiles.get(row.patient_id);
    if (!profile || (!profile.items.length && !profile.due_summaries.length)) return withCare({ ...resetManualOperationalStatus(row), insurance_cards });

    const phifTracks = phifDueSummariesToTracks(profile.due_summaries);
    const nearestTrack = pickDisplayDueTrack(phifTracks);
    const latestPhifDate = profile.items
      .map((item) => item.latest_dispensing_date)
      .filter(Boolean)
      .sort()
      .at(-1) ?? null;

    return withCare({
      ...resetManualOperationalStatus(row),
      insurance_cards,
      next_due_date: nearestTrack?.next_due_date ?? null,
      remaining_days: nearestTrack?.remaining_days ?? null,
      active_tracks_count: phifTracks.length,
      active_tracks: phifTracks,
      tracks: phifTracks,
      last_dispensing_date: latestPhifDate,
      last_pharmacy_id: latestPhifDate ? pharmacy_id : null,
      last_pharmacy_name: latestPhifDate ? TIRYAQ_PHARMACY_NAME : null,
      phif_due_summaries: profile.due_summaries,
      phif_preparation_items: profile.preparation_items,
      phif_preparation_issue: profile.preparation_issue,
      phif_nearest_due_item_count: profile.nearest_due_item_count,
    });
  });
}

export const getPatient = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, admin } = await ctx();
    if (!(await authorizePatient(admin, pharmacy_id, data.id))) return null;
    const { data: row } = await admin.from("patients").select("*").eq("id", data.id).maybeSingle();
    if (!row) return null;
    const care = await loadPatientCare(admin, pharmacy_id, [data.id]);
    return { ...row, special_treatments_count: care.forPatient(data.id).special_treatments_count, patient_care_available: care.available };
  });

export const getPatientHistory = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, pharmacy_name, admin } = await ctx();
    if (!(await authorizePatient(admin, pharmacy_id, data.id))) return [];
    const [{ data: rows }, { data: patient }] = await Promise.all([
      admin
      .from("dispensing_transactions")
      .select(
        "id, dispensing_date, transaction_type, items_dispensed, items_remaining, notes, pharmacy_id, cycle_id, is_cancelled, cancellation_reason, pharmacies!dispensing_transactions_pharmacy_id_fkey(name)",
      )
      .eq("patient_id", data.id)
      .eq("pharmacy_id", pharmacy_id)
      .order("dispensing_date", { ascending: false })
      .limit(200),
      admin.from("patients").select("insurance_card_number").eq("id", data.id).maybeSingle(),
    ]);
    const manualRows = rows ?? [];
    const care = await loadPatientCare(admin, pharmacy_id, [data.id]);
    const externalRows = externalHistory(care.events, pharmacy_id);
    const sortHistory = (entries: any[]) => entries.sort((a, b) => String(b.dispensing_date ?? "").localeCompare(String(a.dispensing_date ?? "")));
    if (pharmacy_name !== TIRYAQ_PHARMACY_NAME) return sortHistory([...manualRows, ...externalRows]);

    const profile = await loadPatientPhifProfile(admin, pharmacy_id, data.id, patient?.insurance_card_number ?? null, manualRows);
    return [...buildPhifHistoryRows(profile, pharmacy_id, TIRYAQ_PHARMACY_NAME), ...externalRows].sort((a: any, b: any) =>
      String(b.dispensing_date ?? "").localeCompare(String(a.dispensing_date ?? "")),
    );
  });

export const getPatientManualArchive = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, pharmacy_name, admin } = await ctx();
    if (pharmacy_name !== TIRYAQ_PHARMACY_NAME) return [];
    if (!(await authorizePatient(admin, pharmacy_id, data.id))) return [];
    const { data: rows } = await admin
      .from("dispensing_transactions")
      .select(
        "id, dispensing_date, transaction_type, items_dispensed, items_remaining, notes, pharmacy_id, cycle_id, is_cancelled, cancellation_reason, pharmacies!dispensing_transactions_pharmacy_id_fkey(name)",
      )
      .eq("patient_id", data.id)
      .eq("pharmacy_id", pharmacy_id)
      .order("dispensing_date", { ascending: false })
      .limit(200);
    return (rows ?? []).map((row: any) => ({ ...row, source: "manual_archive" }));
  });

/** Minimal eligibility projection only: no source_transaction_id, no stream_id, no notes. */
export const getPatientDueTracks = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, pharmacy_name, admin } = await ctx();
    if (!(await authorizePatient(admin, pharmacy_id, data.id))) return [];
    const [{ data: rows }, { data: patient }] = await Promise.all([
      admin
      .from("dispensing_due_tracks")
      .select("id, next_due_date, status")
      .eq("patient_id", data.id)
      .neq("status", "Completed")
      .order("next_due_date", { ascending: true }),
      admin.from("patients").select("insurance_card_number").eq("id", data.id).maybeSingle(),
    ]);
    const manualTracks = (rows ?? []).map((t: any) => ({
      id: t.id as string,
      next_due_date: t.next_due_date as string,
      status: t.status as string,
    }));
    if (pharmacy_name !== TIRYAQ_PHARMACY_NAME) {
      const care = await loadPatientCare(admin, pharmacy_id, [data.id]);
      return externalTracks(manualTracks, care.forPatient(data.id).event);
    }
    const profile = await loadPatientPhifProfile(admin, pharmacy_id, data.id, patient?.insurance_card_number ?? null);
    return phifDueSummariesToTracks(profile.due_summaries);
  });

export const getPatientTimeline = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => idSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, admin } = await ctx();
    if (!(await authorizePatient(admin, pharmacy_id, data.id))) return [];
    const [tx, comms] = await Promise.all([
      admin
        .from("dispensing_transactions")
        .select(
          "id, created_at, dispensing_date, transaction_type, notes, is_cancelled, cancellation_reason, pharmacies!dispensing_transactions_pharmacy_id_fkey(name)",
        )
        .eq("patient_id", data.id)
        .eq("pharmacy_id", pharmacy_id)
        .order("created_at", { ascending: false }),
      admin
        .from("communication_logs")
        .select("id, created_at, channel, action_type, pharmacies!communication_logs_pharmacy_id_fkey(name)")
        .eq("patient_id", data.id)
        .eq("pharmacy_id", pharmacy_id)
        .order("created_at", { ascending: false }),
    ]);
    const care = await loadPatientCare(admin, pharmacy_id, [data.id]);
    return [
      ...care.events.map(e => ({ id: `external:${e.id}`, date: `${e.dispensing_date}T12:00:00Z`, type: "external_dispense",
        title: e.is_cancelled ? "صرف خارجي ملغى" : "صرف كامل في صيدلية أخرى", pharmacy: e.pharmacy_name,
        details: e.notes, is_cancelled: e.is_cancelled })),
      ...(tx.data ?? []).map((t: any) => ({
        id: t.id,
        date: t.created_at,
        type: "dispense",
        title: t.is_cancelled ? "ملغاة" : t.transaction_type === "Completed" ? "صرف كامل" : "صرف جزئي",
        pharmacy: t.pharmacies?.name,
        details: t.is_cancelled ? `[ملغاة: ${t.cancellation_reason}] ${t.notes || ""}` : t.notes,
        is_cancelled: t.is_cancelled,
      })),
      ...(comms.data ?? []).map((c: any) => ({
        id: c.id,
        date: c.created_at,
        type: "comm",
        title: c.action_type,
        pharmacy: c.pharmacies?.name,
      })),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  });

const txFilterSchema = z.object({
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  type: z.string().optional(),
});

export const listDispensingTransactions = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => txFilterSchema.parse(d ?? {}))
  .handler(async ({ data }) => {
    const { pharmacy_id, pharmacy_name, admin } = await ctx();
    if (pharmacy_name === TIRYAQ_PHARMACY_NAME) {
      if (data.type && data.type !== "all" && data.type !== "PHIF") return [];
      let q = admin
        .from("phif_invoices")
        .select("id, invoice_key, invoice_number, insurance_card_number, beneficiary_name, dispensing_date, dispensing_time, status, synced_at, pharmacy_id, patient_id, review_status, patients(patient_name, insurance_card_number)")
        .eq("pharmacy_id", pharmacy_id)
        .order("dispensing_date", { ascending: false, nullsFirst: false })
        .order("synced_at", { ascending: false });

      if (data.startDate) q = q.gte("dispensing_date", data.startDate);
      if (data.endDate) q = q.lte("dispensing_date", data.endDate);

      const { data: invoices, error } = await q.limit(1000);
      if (error) throw new Error(error.message);
      const ids = (invoices ?? []).map((invoice: any) => invoice.id);
      const counts = new Map<string, number>();
      if (ids.length > 0) {
        const { data: items, error: itemError } = await admin
          .from("phif_invoice_items")
          .select("phif_invoice_id")
          .in("phif_invoice_id", ids);
        if (itemError) throw new Error(itemError.message);
        for (const item of items ?? []) {
          counts.set(item.phif_invoice_id, (counts.get(item.phif_invoice_id) ?? 0) + 1);
        }
      }

      return (invoices ?? []).map((invoice: any) => ({
        id: `phif:${invoice.id}`,
        patient_id: invoice.patient_id,
        patient_name: invoice.patients?.patient_name || invoice.beneficiary_name || "مستفيد غير معروف",
        insurance_card_number: invoice.insurance_card_number ?? invoice.patients?.insurance_card_number ?? null,
        pharmacy_id: invoice.pharmacy_id,
        pharmacy_name: TIRYAQ_PHARMACY_NAME,
        transaction_type: "PHIF",
        items_dispensed: counts.get(invoice.id) ?? 0,
        items_remaining: null,
        notes: invoice.invoice_number || invoice.invoice_key,
        dispensing_date: invoice.dispensing_date
          ? `${invoice.dispensing_date}T${invoice.dispensing_time || "12:00:00"}Z`
          : invoice.synced_at,
        created_at: invoice.synced_at,
        is_cancelled: false,
        cancellation_reason: null,
        source: "phif",
        invoice_id: invoice.id,
        invoice_key: invoice.invoice_key,
        invoice_number: invoice.invoice_number,
        review_status: invoice.review_status ?? "pending",
      }));
    }
    let q = admin
      .from("dispensing_transactions")
      .select(
        `id, patient_id, transaction_type, items_dispensed, items_remaining, notes, dispensing_date, created_at, pharmacy_id, is_cancelled, cancellation_reason,
         patients(patient_name, insurance_card_number, national_id),
         pharmacies!dispensing_transactions_pharmacy_id_fkey(name)`,
      )
      .eq("pharmacy_id", pharmacy_id)
      .order("dispensing_date", { ascending: false })
      .order("created_at", { ascending: false });

    if (data.startDate) q = q.gte("dispensing_date", `${data.startDate}T00:00:00Z`);
    if (data.endDate) q = q.lte("dispensing_date", `${data.endDate}T23:59:59Z`);
    if (data.type && data.type !== "all") q = q.eq("transaction_type", data.type as never);

    const { data: rows, error } = await q.limit(1000);
    if (error) throw new Error(error.message);
    return (rows ?? []).map((d: any) => ({
      id: d.id,
      patient_id: d.patient_id,
      patient_name: d.patients?.patient_name || "مستفيد غير معروف",
      insurance_card_number: d.patients?.insurance_card_number ?? null,
      pharmacy_id: d.pharmacy_id,
      pharmacy_name: d.pharmacies?.name || "صيدلية غير معروفة",
      transaction_type: d.transaction_type,
      items_dispensed: d.items_dispensed,
      items_remaining: d.items_remaining,
      notes: d.notes,
      dispensing_date: d.dispensing_date,
      created_at: d.created_at,
      is_cancelled: d.is_cancelled,
      cancellation_reason: d.cancellation_reason,
    }));
  });

const pharmacyUpdateSchema = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
  phone: z.string().optional(),
});

export const updateCurrentPharmacy = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) => pharmacyUpdateSchema.parse(d))
  .handler(async ({ data }) => {
    const { pharmacy_id, admin } = await ctx();
    const { error } = await admin
      .from("pharmacies")
      .update({ name: data.name, address: data.address ?? null, phone: data.phone ?? null })
      .eq("id", pharmacy_id);
    if (error) return { ok: false as const };
    return { ok: true as const };
  });
