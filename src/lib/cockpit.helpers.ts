import type { PatientStatusRow } from "./queries";

type CockpitPatient = Pick<PatientStatusRow, "patient_id" | "patient_name" | "phone" | "next_due_date" | "tracks" | "is_archived" | "is_follow_up_suspended"> & Pick<Partial<PatientStatusRow>, "phif_due_summaries">;

export const COCKPIT_SYNC_WARNING_HOURS = 24;
export function cockpitSyncStopped(lastSuccess: string | null, now = Date.now()) {
  if (!lastSuccess || !Number.isFinite(Date.parse(lastSuccess))) return null;
  return now - Date.parse(lastSuccess) >= COCKPIT_SYNC_WARNING_HOURS * 60 * 60 * 1000;
}

/** Select existing due tracks; do not recalculate medication due dates or cycles. */
export function cockpitPatientLists(rows: CockpitPatient[], today: string, until: string) {
  const active = rows.filter(row => !row.is_archived && !row.is_follow_up_suspended);
  const dates = (row: CockpitPatient) => [...new Set([
    ...(row.tracks || []).map(track => track.next_due_date),
    ...(row.phif_due_summaries || []).map(track => track.next_due_date),
    row.next_due_date,
  ].filter((date): date is string => !!date))].sort();
  const select = (predicate: (date: string) => boolean) => active.flatMap(row => {
    const due = dates(row).find(predicate);
    return due ? [{ ...row, displayDue: due }] : [];
  }).sort((a, b) => a.displayDue.localeCompare(b.displayDue) || a.patient_name.localeCompare(b.patient_name, "ar"));
  return {
    due: select(date => date >= today && date <= until),
    overdue: select(date => date < today),
  };
}