import { describe, it, expect } from "vitest";
import { loadPatientCare } from "../patient-care.server";
import { latestExternal } from "../patient-care.helpers";

function dbFor(tables: Record<string, any[]>, cap = 500) {
  const calls: { table: string; from: number; fields: string; pharmacy: string }[] = [];
  return { calls, from(table: string) {
    let rows = tables[table] ?? [], fields = "", pharmacy = "", count = false;
    const q: any = {
      select: (s: string, options?: { count: string }) => { fields = s; count = options?.count === "exact"; return q; },
      eq: (k: string, v: string) => { pharmacy = v; rows = rows.filter(r => r[k] === v); return q; },
      in: (k: string, ids: string[]) => { rows = rows.filter(r => ids.includes(r[k])); return q; },
      order: () => { rows = [...rows].sort((a,b) => a.id.localeCompare(b.id)); return q; },
      range: async (from: number, to: number) => {
        calls.push({ table, from, fields, pharmacy });
        return { data: rows.slice(from, from + Math.min(cap, to - from + 1)), count: count ? rows.length : null, error: null };
      },
    }; return q;
  } };
}
describe("batched patient care reads", () => {
  it("reads two empty tables in two requests for 692 authorized patients", async () => {
    const db = dbFor({});
    const result = await loadPatientCare(db, "a", Array.from({ length: 692 }, (_, i) => String(i)));
    expect(db.calls).toHaveLength(2);
    expect(result.available).toBe(true);
    expect(db.calls.every(c => c.pharmacy === "a" && c.fields !== "*")).toBe(true);
  });
  it("preserves all pages, versions, cancellations and scope with a lower API cap", async () => {
    const ids = Array.from({ length: 105 }, (_, i) => `p${i}`);
    const events = Array.from({ length: 507 }, (_, i) => ({ id: String(i).padStart(4,"0"), pharmacy_id: "a",
      patient_id: ids[i % ids.length], dispensing_date: `2026-11-${String(i % 28 + 1).padStart(2,"0")}`,
      is_cancelled: i % 3 === 0, version: i + 1, pharmacy_name: "external", notes: "note" }));
    const treatments = events.map(e => ({ ...e, is_deleted: e.version % 2 === 0, medicine_name: "medicine" }));
    const db = dbFor({ external_dispensing_events: [...events, { ...events[0], id: "zz", pharmacy_id: "b" }, { ...events[0], id: "zy", patient_id: "unauthorized" }], patient_special_treatments: treatments }, 37);
    const result = await loadPatientCare(db, "a", ids);
    expect(result.events).toEqual(events);
    expect(result.treatments).toEqual(treatments);
    for (const id of ids) {
      expect(result.forPatient(id)).toEqual({ event: latestExternal(events.filter(e => e.patient_id === id)),
        special_treatments_count: treatments.filter(t => t.patient_id === id && !t.is_deleted).length });
    }
    expect(result.forPatient("unauthorized")).toEqual({ event: null, special_treatments_count: 0 });
  });
  it("does not query empty patient scopes", async () => {
    const db = dbFor({}); await loadPatientCare(db, "a", []); expect(db.calls).toHaveLength(0);
  });
  it("reads only eligibility and counter fields for the list, without treatment details", async () => {
    const db = dbFor({ external_dispensing_events: [{ id: "e", patient_id: "p", pharmacy_id: "a", dispensing_date: "2026-12-01" }],
      patient_special_treatments: [{ id: "t", patient_id: "p", pharmacy_id: "a", is_deleted: false }] });
    await loadPatientCare(db, "a", ["p"], { summary: true });
    expect(db.calls).toHaveLength(2);
    expect(db.calls[0].fields).toBe("id,patient_id,dispensing_date,is_cancelled,version");
    expect(db.calls[1].fields).toBe("id,patient_id,is_deleted");
  });
  it("rejects an empty page before the known end", async () => {
    let calls = 0;
    const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q,
      range: async () => ({ data: calls++ < 2 ? [{ id: "one", patient_id: "p" }] : [], count: 3 }) };
    await expect(loadPatientCare({ from: () => q }, "a", ["p"])).rejects.toThrow();
  });
  it("rejects repeated pages instead of returning partial data", async () => {
    const q: any = { select: () => q, eq: () => q, in: () => q, order: () => q,
      range: async () => ({ data: [{ id: "same", patient_id: "p" }] }) };
    await expect(loadPatientCare({ from: () => q }, "a", ["p"])).rejects.toThrow();
  });
});
