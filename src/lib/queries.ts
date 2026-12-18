import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { currentSession } from "@/lib/auth.functions";
import { daysUntilDate } from "@/lib/date";
import { patientListCacheOptions, patientSessionScope } from "./patient-cache.helpers";
import {
  listPatientStatuses,
  getPatient,
  getPatientHistory,
  getPatientManualArchive,
  getPatientDueTracks,
  getPatientTimeline,
  listDispensingTransactions,
} from "@/lib/reads.functions";

export function useSession() {
  return useQuery({
    queryKey: ["session"],
    queryFn: () => currentSession(),
    staleTime: 30_000,
  });
}

export function usePharmacies() {
  return useQuery({
    queryKey: ["pharmacies"],
    queryFn: async (): Promise<{ id: string; name: string }[]> => {
      const { data, error } = await supabase
        .from("v_pharmacies_public" as never)
        .select("id, name")
        .order("name");
      if (error) throw error;
      return (data ?? []) as unknown as { id: string; name: string }[];
    },
    staleTime: 5 * 60_000,
  });
}

export type PatientStatusRow = {
  patient_id: string;
  patient_name: string;
  insurance_card_number: string | null;
  insurance_cards?: { card_number: string; status: "current" | "previous" }[];
  national_id: string | null;
  phone: string | null;
  review_status: "ok" | "needs_review";
  is_favorite: boolean;
  is_archived: boolean;
  is_follow_up_suspended: boolean;
  follow_up_suspension_reason: string | null;
  current_cycle_id: string | null;
  current_cycle_status: "Waiting" | "Partial" | "Completed" | "Remaining" | null;
  current_cycle_started_at: string | null;
  next_due_date: string | null;
  remaining_days: number | null;
  active_tracks_count: number;
  active_tracks?:
    | {
        id?: string;
        next_due_date: string | null;
        remaining_days?: number | null;
        status: string;
        source?: "manual" | "phif" | "manual+phif" | "external";
        phif_item_count?: number;
      }[]
    | null;
  tracks:
    | { 
        id?: string; 
        next_due_date: string | null; 
        remaining_days?: number | null; 
        status: string;
        source?: "manual" | "phif" | "manual+phif" | "external";
        phif_item_count?: number;
      }[]
    | null;
  phif_due_summaries?: { next_due_date: string; item_count: number; days_until_due: number | null }[];
  phif_nearest_due_item_count?: number;
  special_treatments_count?: number;
  patient_care_available?: boolean;
  external_dispensing_date?: string;
  phif_preparation_items?: import("./phif-preparation-list.helpers").PreparationItem[];
  phif_preparation_issue?: string | null;
  last_pharmacy_id: string | null;
  last_pharmacy_name: string | null;
  last_dispensing_date: string | null;
  pharmacy_count: number;
  is_shared: boolean;
};

export function usePatientStatuses(enabled = true) {
  const session = useSession();
  const scope = session.isError ? null : patientSessionScope(session.data);
  return useQuery({
    ...patientListCacheOptions,
    enabled: enabled && !!scope,
    queryKey: ["patient_status", scope],
    queryFn: async (): Promise<PatientStatusRow[]> => {
      const rows = (await listPatientStatuses()) as unknown as PatientStatusRow[];
      return rows.map((row) => {
        if (!row.phif_due_summaries?.length) return row;
        const summaries = row.phif_due_summaries.map((summary) => ({
          ...summary, days_until_due: daysUntilDate(summary.next_due_date),
        }));
        const tracks = (row.tracks ?? []).map((track) => ({
          ...track, remaining_days: daysUntilDate(track.next_due_date),
        }));
        const display = tracks.find((track) => track.remaining_days !== null && track.remaining_days >= -2) ?? tracks[0];
        return { ...row, tracks, active_tracks: tracks, phif_due_summaries: summaries,
          next_due_date: display?.next_due_date ?? null,
          remaining_days: display?.remaining_days ?? null };
      });
    },
  });
}

export function usePatient(id: string | undefined) {
  return useQuery({
    enabled: !!id,
    queryKey: ["patient", id],
    queryFn: async () => await getPatient({ data: { id: id! } }),
  });
}

export function usePatientHistory(id: string | undefined) {
  return useQuery({
    enabled: !!id,
    queryKey: ["patient_history", id],
    queryFn: async () => await getPatientHistory({ data: { id: id! } }),
  });
}

export function usePatientDueTracks(id: string | undefined, enabled = true) {
  const session = useSession();
  const scope = session.isError ? null : patientSessionScope(session.data);
  return useQuery({
    enabled: enabled && !!id && !!scope,
    queryKey: ["patient_due_tracks", id, scope],
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => await getPatientDueTracks({ data: { id: id! } }),
  });
}

export type DispensingTransactionRow = {
  id: string;
  patient_id: string;
  patient_name: string;
  insurance_card_number: string | null;
  insurance_cards?: { card_number: string; status: "current" | "previous" }[];
  pharmacy_id: string;
  pharmacy_name: string;
  transaction_type: "Partial" | "Remaining" | "Completed" | "PHIF";
  items_dispensed: number | null;
  items_remaining: number | null;
  notes: string | null;
  dispensing_date: string;
  created_at: string;
  is_cancelled?: boolean;
  cancellation_reason?: string | null;
  source?: "manual" | "phif" | "manual_archive";
  invoice_id?: string;
  invoice_key?: string;
  invoice_number?: string | null;
  review_status?: string | null;
};

export function useDispensingTransactions(options: {
  startDate?: string;
  endDate?: string;
  pharmacyId?: string;
  type?: string;
  search?: string;
}) {
  return useQuery({
    queryKey: ["dispensing_transactions", options],
    queryFn: async (): Promise<DispensingTransactionRow[]> => {
      const rows = (await listDispensingTransactions({
        data: {
          startDate: options.startDate,
          endDate: options.endDate,
          type: options.type,
        },
      })) as unknown as DispensingTransactionRow[];
      let results = rows;
      if (options.pharmacyId && options.pharmacyId !== "all") {
        results = results.filter((r) => r.pharmacy_id === options.pharmacyId);
      }
      if (options.search) {
        const q = options.search.toLowerCase();
        results = results.filter(
          (r) =>
            r.patient_name.toLowerCase().includes(q) ||
            (r.insurance_card_number && r.insurance_card_number.includes(q)) ||
            (r.insurance_cards ?? []).some((card) => card.card_number.includes(q)) ||
            (r.invoice_number && r.invoice_number.toLowerCase().includes(q)) ||
            (r.invoice_key && r.invoice_key.toLowerCase().includes(q)),
        );
      }
      return results;
    },
  });
}

export function usePatientManualArchive(id: string | undefined) {
  return useQuery({
    enabled: !!id,
    queryKey: ["patient_manual_archive", id],
    queryFn: async () => await getPatientManualArchive({ data: { id: id! } }),
  });
}

export type ActivityLog = {
  id: string;
  created_at: string;
  pharmacy_id: string;
  pharmacy_name: string;
  action_type: string;
  details: any;
};

export function useActivityLogs() {
  return useQuery({
    queryKey: ["activity_logs"],
    queryFn: async (): Promise<ActivityLog[]> => {
      const { data, error } = await supabase
        .from("audit_log")
        .select(`
          id, 
          created_at, 
          pharmacy_id, 
          action_type, 
          details,
          pharmacies:pharmacy_id!audit_log_pharmacy_id_fkey(name)
        `)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return (data || []).map((d: any) => ({
        ...d,
        pharmacy_name: d.pharmacies?.name || "صيدلية غير معروفة",
      }));
    },
  });
}

export function usePatientDetail(id: string) {
  return useQuery({
    queryKey: ["patient_detail", id],
    queryFn: async (): Promise<PatientStatusRow | null> => {
      const rows = (await listPatientStatuses()) as unknown as PatientStatusRow[];
      return rows.find((r) => r.patient_id === id) ?? null;
    },
  });
}

export function usePatientTimeline(id: string) {
  return useQuery({
    queryKey: ["patient_timeline", id],
    queryFn: async () => await getPatientTimeline({ data: { id } }),
  });
}
