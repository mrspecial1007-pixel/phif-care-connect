import type { PatientStatusRow } from "./queries";
import { nameMatchesQuery } from "./name-normalize";
import { buildPhifPreparationIndex } from "./phif-preparation.helpers";
import { statusMeta } from "./patient-status-display";
import { libyaToday } from "./patient-care.helpers";

export type PatientListInput = { view: "dashboard" | "patients"; q: string; filter: string };
export function patientDays(date: string | null | undefined, today = libyaToday()) {
  return date
    ? Math.round(
        (Date.parse(date.slice(0, 10) + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) /
          86400000,
      )
    : null;
}
export function currentPatientRows(rows: PatientStatusRow[], today = libyaToday()) {
  return rows.map((row) => {
    if (!row.phif_due_summaries?.length) return row;
    const summaries = row.phif_due_summaries.map((s) => ({
      ...s,
      days_until_due: patientDays(s.next_due_date, today),
    }));
    const tracks = (row.tracks ?? []).map((t) => ({
      ...t,
      remaining_days: patientDays(t.next_due_date, today),
    }));
    const display =
      tracks.find((t) => t.remaining_days !== null && t.remaining_days >= -2) ?? tracks[0];
    return {
      ...row,
      tracks,
      active_tracks: tracks,
      phif_due_summaries: summaries,
      next_due_date: display?.next_due_date ?? null,
      remaining_days: display?.remaining_days ?? null,
    };
  });
}
export function dashboardPatientStats(rows: PatientStatusRow[]) {
  const r = rows ?? [];
  let review = 0,
    partial = 0,
    overdue = 0,
    due = 0,
    shared = 0,
    withPhone = 0,
    noPhone = 0;
  for (const x of r) {
    if (x.is_follow_up_suspended) continue;
    const m = statusMeta(x);
    if (m.key === "review") review++;
    else if (m.key === "partial") partial++;
    else if (m.key === "overdue" && x.remaining_days !== null && x.remaining_days >= -50) overdue++;
    else if (m.key === "due") due++;
    if (x.is_shared) shared++;
    if (x.phone && x.phone.trim()) withPhone++;
    else noPhone++;
  }
  return { total: r.length, review, partial, overdue, due, shared, withPhone, noPhone };
}
export function selectDashboardPatients(
  rows: PatientStatusRow[],
  q: string,
  filter: string,
  isTiryaq: boolean,
  from = "",
  to = "",
) {
  const preparation =
    filter === "preparation" ? buildPhifPreparationIndex(rows, from, to) : new Map();
  if (!rows) return [];
  const searching = !!q.trim();
  const list = rows.filter((r) => {
    const matchSearch =
      !searching ||
      nameMatchesQuery(r.patient_name, q) ||
      (r.insurance_card_number ?? "").includes(q.trim()) ||
      (r.insurance_cards ?? []).some((card) => card.card_number.includes(q.trim())) ||
      (r.national_id ?? "").includes(q.trim()) ||
      (r.phone ?? "").includes(q.trim());
    if (!matchSearch) return false;
    if (filter === "preparation") return isTiryaq && preparation.has(r.patient_id);
    if (searching) return true;
    if (filter === "shared" && !r.is_shared) return false;
    if (filter === "review" && r.review_status !== "needs_review") return false;
    if (
      filter === "overdue" &&
      !(r.remaining_days !== null && r.remaining_days < 0 && r.remaining_days >= -50)
    )
      return false;
    if (filter === "old_follow_up" && !(r.remaining_days !== null && r.remaining_days < -50))
      return false;
    if (filter === "partial" && r.current_cycle_status !== "Partial") return false;
    if (filter === "has_phone" && !(r.phone && r.phone.trim())) return false;
    if (filter === "no_phone" && r.phone && r.phone.trim()) return false;
    if (filter === "favorite" && !r.is_favorite) return false;
    if (filter === "suspended" && !r.is_follow_up_suspended) return false;

    if (filter === "active") {
      if (r.is_follow_up_suspended) return false;
      if (r.remaining_days !== null && r.remaining_days < -50) return false;
      if (r.remaining_days !== null && r.remaining_days < -2 && r.remaining_days >= -50)
        return false;
      return true;
    }

    if (filter === "all") return true;

    return true;
  });

  const sorted = [...list].sort((a, b) => {
    if (filter === "preparation") {
      const first = preparation.get(a.patient_id)!.dueDates[0].date;
      const second = preparation.get(b.patient_id)!.dueDates[0].date;
      return first.localeCompare(second) || a.patient_name.localeCompare(b.patient_name, "ar");
    }
    const getPriority = (row: any) => {
      const days = row.remaining_days;
      if (days === -1) return 0;
      if (days === -2) return 1;
      if (days === 0) return 2;
      if (days > 0) return 3;
      if (days !== null && days < -2) return 4;
      return 5;
    };

    const pa = getPriority(a);
    const pb = getPriority(b);

    if (pa !== pb) return pa - pb;

    if (a.remaining_days !== null && b.remaining_days !== null) {
      if (pa === 0 || pa === 1) {
        // Both are high-priority overdue (-1 or -2)
        // We want the closest to being due first (least negative absolute value)
        // -1 (overdue 1 day) should come before -2 (overdue 2 days)
        return b.remaining_days - a.remaining_days;
      }
      if (pa === 4) {
        // General overdue (days < -2)
        // Closest first: -3, -4, -5...
        // Higher numeric value (closer to 0) first
        return b.remaining_days - a.remaining_days;
      }
      return a.remaining_days - b.remaining_days;
    }
    return a.patient_name.localeCompare(b.patient_name, "ar");
  });

  return filter === "preparation"
    ? [...new Map(sorted.map((row) => [row.patient_id, row])).values()]
    : sorted;
}
export function selectPatientList(rows: PatientStatusRow[], q: string, filter: string) {
  if (!rows) return [];
  const qd = q.trim();
  const list = rows.filter((r) => {
    const matchSearch =
      !qd ||
      nameMatchesQuery(r.patient_name, q) ||
      (r.insurance_card_number ?? "").includes(qd) ||
      (r.insurance_cards ?? []).some((card) => card.card_number.includes(qd)) ||
      (r.national_id ?? "").includes(qd) ||
      (r.phone ?? "").includes(qd);
    if (!matchSearch) return false;

    // While searching, include archived matches too. Server-side reads still
    // restrict rows to the current pharmacy session.
    if (qd) return true;

    if (filter === "archived") return !!r.is_archived;
    if (r.is_archived) return false;

    // "الكل" = no status/favorite/phone/pharmacy filtering for non-archived rows.
    switch (filter) {
      case "all":
        return r.remaining_days === null || r.remaining_days >= -3;
      case "active":
        return !r.is_follow_up_suspended && (r.remaining_days === null || r.remaining_days >= -2);
      case "favorite":
        return !!r.is_favorite;
      case "overdue":
        return r.remaining_days !== null && r.remaining_days < 0 && r.remaining_days >= -50;
      case "old_follow_up":
        return r.remaining_days !== null && r.remaining_days < -50;
      case "partial":
        return r.current_cycle_status === "Partial";
      case "shared":
        return !!r.is_shared;
      case "has_phone":
        return !!(r.phone && r.phone.trim());
      case "no_phone":
        return !(r.phone && r.phone.trim());
      case "review":
        return r.review_status === "needs_review";
      default:
        return true;
    }
  });

  return [...list].sort((a, b) => {
    const getPriority = (row: any) => {
      const days = row.remaining_days;
      if (days === -3) return 0;
      if (days === -2) return 1;
      if (days === -1) return 2;
      if (days === 0) return 3;
      if (days === 1) return 4;
      if (days === 2) return 5;
      if (days === 3) return 6;
      if (days !== null && days > 3) return 7;
      if (days !== null && days < -3) return 8;
      return 9;
    };

    const pa = getPriority(a);
    const pb = getPriority(b);

    if (pa !== pb) return pa - pb;

    if (a.remaining_days !== null && b.remaining_days !== null) {
      return a.remaining_days - b.remaining_days;
    }
    return a.patient_name.localeCompare(b.patient_name, "ar");
  });
}
