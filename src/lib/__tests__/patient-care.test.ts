import { describe, it, expect } from "vitest";
import { careDate, dueAfter28, externalHistory, externalInput, externalProfile, externalTracks, latestExternal, libyaToday, treatmentInput } from "../patient-care.helpers";
import { loadPatientCare } from "../patient-care.server";

const event = { id: "e", patient_id: "p", dispensing_date: "2026-11-10", is_cancelled: false };
const profile = { items: [
  { active_ingredient: "A", next_due_date: "2026-11-20", latest_dispensing_date: "2026-10-23", movements: [{ quantity: 8 }] },
  { active_ingredient: "B", next_due_date: "2026-12-20", latest_dispensing_date: "2026-11-22", movements: [] },
], due_summaries: [] as { next_due_date: string; item_count: number }[], nearest_due_date: null, nearest_due_items: [], nearest_due_item_count: 0 };

describe("patient care dates and eligibility", () => {
  it("uses Libya calendar at UTC midnight boundary", () => expect(libyaToday(new Date("2026-11-01T22:30:00Z"))).toBe("2026-11-02"));
  it("adds 28 days across leap month", () => expect(dueAfter28("2024-02-01")).toBe("2024-02-29"));
  it("rejects invalid calendar dates and future dates", () => {
    expect(careDate.safeParse("2026-02-30").success).toBe(false);
    expect(careDate.safeParse("9999-01-01").success).toBe(false);
    expect(careDate.safeParse("2024-02-29").success).toBe(true);
  });
  it("selects actual date, ignores cancellation and input order", () => {
    const old = { ...event, id: "old", dispensing_date: "2026-10-01" };
    expect(latestExternal([event, old, { ...event, id: "cancel", dispensing_date: "2026-12-01", is_cancelled: true }])?.id).toBe("e");
    expect(latestExternal([old, { ...event, is_cancelled: true }])?.id).toBe("old");
  });
  it("Tiryaq: updates due dates without changing original dispensing or quantities", () => {
    const next = externalProfile(profile, event);
    expect(next.items.map(i => i.next_due_date)).toEqual(["2026-12-08", "2026-12-20"]);
    expect(next.items[0].movements).toEqual(profile.items[0].movements);
    expect(next.items[0].latest_dispensing_date).toBe("2026-10-23");
    expect(profile.items[0].next_due_date).toBe("2026-11-20");
    expect(next.due_summaries.map(s => s.item_count)).toEqual([1, 1]);
  });
  it("Andalus: preserves later internal streams", () => {
    const tracks = externalTracks([{ id: "a", next_due_date: "2026-11-20" }, { id: "b", next_due_date: "2026-12-20" }], event);
    expect(tracks.map(t => t.next_due_date)).toEqual(["2026-12-08", "2026-12-20"]);
  });
  it("works with no imported medication or manual history", () => {
    expect(externalTracks([], event)[0].next_due_date).toBe("2026-12-08");
    expect(externalProfile({ ...profile, items: [] }, event).nearest_due_date).toBe("2026-12-08");
  });
  it("full external dispensing consolidates fulfilled manual tracks without persisting changes", () => {
    const tracks = [{ next_due_date: "2026-11-10" }, { next_due_date: "2026-11-20" }];
    expect(externalTracks(tracks, event)).toHaveLength(1);
    expect(tracks).toHaveLength(2);
  });
  it("no event preserves legacy results exactly; cancellation recomputes from originals", () => {
    expect(externalProfile(profile, null)).toBe(profile);
    expect(externalTracks([], null)).toEqual([]);
    expect(externalProfile(profile, latestExternal([{ ...event, is_cancelled: true }]))).toBe(profile);
  });
  it("edit to an older date does not leave the old external due date behind", () => {
    expect(externalProfile(profile, { ...event, dispensing_date: "2026-10-01" }).items[0].next_due_date).toBe("2026-11-20");
  });
  it("keeps stopped medications stopped", () => {
    const stopped = { ...profile.items[0], follow_up_status: "stopped" };
    expect(externalProfile({ ...profile, items: [stopped] }, event).items[0]).toBe(stopped);
  });
  it("history explicitly marks external and does not invent quantities", () => {
    const row = externalHistory([event], "pharmacy")[0];
    expect(row.source).toBe("external"); expect(row.items_dispensed).toBeNull(); expect(row.external_event_id).toBe("e");
  });
  it("treatments require a name and a replacement target only for alternatives", () => {
    expect(treatmentInput.safeParse({ medicine_name: "A", treatment_type: "additional" }).success).toBe(true);
    expect(treatmentInput.safeParse({ medicine_name: "A", treatment_type: "alternative" }).success).toBe(false);
    expect(treatmentInput.safeParse({ medicine_name: "A", treatment_type: "alternative", alternative_for: "B" }).success).toBe(true);
    expect(externalInput.safeParse({ dispensing_date: "2026-01-01", pharmacy_id: "injected" }).success).toBe(false);
  });
});

describe("scoped paged reads", () => {
  it("loads all pages and counts only non-deleted treatments", async () => {
    const calls: any[] = [];
    const db = { from: (table: string) => {
      const q: any = { select: () => q, eq: (k: string, v: string) => { calls.push([k,v]); return q; },
        in: (k: string, v: string[]) => { calls.push([k,v]); return q; }, order: () => q,
        range: (from: number) => ({ data: table === "external_dispensing_events" ? (from === 0 ? [event] : []) : from === 0
          ? Array.from({ length: 500 }, (_, i) => ({ id: String(i), patient_id: "p", is_deleted: i === 0 })) : from === 500 ? [{ id: "500", patient_id: "p", is_deleted: false }] : [], error: null }) };
      return q;
    } };
    const result = await loadPatientCare(db, "pharmacy", ["p"]);
    expect(result.forPatient("p").special_treatments_count).toBe(500);
    expect(result.forPatient("other").event).toBeNull();
    expect(calls.filter(c => c[0] === "pharmacy_id").every(c => c[1] === "pharmacy")).toBe(true);
  });
  it("does not mask network/permission errors as empty results", async () => {
    const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q, range: () => ({ error: { code: "42501" } }) };
    await expect(loadPatientCare({ from: () => q }, "p", ["a"])).rejects.toThrow();
  });
});
