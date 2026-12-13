import { z } from "zod";

export function libyaToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli" }).format(now);
}
export function dueAfter28(date: string) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 28 * 86400000).toISOString().slice(0, 10);
}
export function remainingDays(date: string, today = libyaToday()) {
  return Math.round((Date.parse(date.slice(0, 10)) - Date.parse(today)) / 86400000);
}
export const careDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && value <= libyaToday();
}, "Invalid or future dispensing date");
const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null);
export const treatmentInput = z.object({
  medicine_name: z.string().trim().min(1).max(300), strength: optionalText(150),
  manufacturer: optionalText(300), treatment_type: z.enum(["additional", "alternative"]),
  alternative_for: optionalText(300), notes: optionalText(2000),
}).strict().refine(v => v.treatment_type !== "alternative" || !!v.alternative_for, "Alternative target required");
export const externalInput = z.object({ dispensing_date: careDate, pharmacy_name: optionalText(300), notes: optionalText(2000) }).strict();
export type ExternalEvent = {
  id: string; patient_id: string; dispensing_date: string; is_cancelled: boolean;
  pharmacy_name?: string | null; notes?: string | null; created_at?: string; version?: number;
};
export function latestExternal(events: ExternalEvent[]) {
  return events.filter(e => !e.is_cancelled).sort((a, b) => b.dispensing_date.localeCompare(a.dispensing_date))[0] ?? null;
}

/** External full dispensing is a floor, never a replacement for a later internal due date. */
export function externalTracks(tracks: any[], event: ExternalEvent | null) {
  if (!event) return tracks;
  const floor = dueAfter28(event.dispensing_date);
  const base = tracks.length ? tracks : [{ id: `external:${event.id}`, status: "Waiting", source: "external" }];
  const updated = base.map(track => {
    if (track.next_due_date && track.next_due_date >= floor) return track;
    return { ...track, next_due_date: floor, remaining_days: remainingDays(floor), source: "external",
      external_event_id: event.id };
  }).sort((a, b) => a.next_due_date.localeCompare(b.next_due_date));
  return updated.filter((track, index) => track.next_due_date !== floor ||
    updated.findIndex(t => t.next_due_date === floor) === index);
}
export function externalProfile<T extends { items: any[]; due_summaries: any[]; nearest_due_date: any; nearest_due_items: any[]; nearest_due_item_count: number }>(profile: T, event: ExternalEvent | null): T {
  if (!event) return profile;
  const floor = dueAfter28(event.dispensing_date);
  const items = profile.items.map(item => item.follow_up_status === "stopped" || (item.next_due_date && item.next_due_date >= floor)
    ? item : { ...item, next_due_date: floor, days_until_due: remainingDays(floor), external_event_id: event.id });
  const counts = new Map<string, number>();
  for (const item of items) if (item.follow_up_status !== "stopped" && item.next_due_date) counts.set(item.next_due_date, (counts.get(item.next_due_date) ?? 0) + 1);
  // Full external dispensing remains meaningful even without imported medication history.
  if (!counts.size) counts.set(floor, 0);
  const due_summaries = [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([next_due_date, item_count]) => ({ next_due_date, item_count, days_until_due: remainingDays(next_due_date) }));
  const nearest = due_summaries[0]?.next_due_date ?? null;
  return { ...profile, items, due_summaries, nearest_due_date: nearest,
    nearest_due_item_count: due_summaries[0]?.item_count ?? 0,
    nearest_due_items: items.filter(i => i.follow_up_status !== "stopped" && i.next_due_date === nearest).map(i => [i.active_ingredient, i.strength].filter(Boolean).join(" ")) };
}
export function externalHistory(events: ExternalEvent[], pharmacyId: string) {
  return events.map(e => ({ ...e, id: `external:${e.id}`, external_event_id: e.id, source: "external",
    transaction_type: "External", dispensing_date: `${e.dispensing_date}T12:00:00Z`, pharmacy_id: pharmacyId,
    pharmacies: { name: e.pharmacy_name ?? "صيدلية أخرى" }, items_dispensed: null, items_remaining: null,
    cycle_id: null, cancellation_reason: null }));
}
