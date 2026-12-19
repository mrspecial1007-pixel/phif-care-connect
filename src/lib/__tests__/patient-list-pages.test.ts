import { afterEach, describe, expect, it, vi } from "vitest";
import type { PatientStatusRow } from "../queries";
import { patientStatusPage } from "../patient-list.server";
import {
  currentPatientRows,
  dashboardPatientStats,
  selectDashboardPatients,
  selectPatientList,
} from "../patient-list.helpers";
import { loadPatientStatusesForPharmacy, loadPhifStatusItems } from "../reads.functions";
import { buildPhifMedicationProfileFromRows } from "../phif-invoices.functions";

vi.mock("../pharmacy-isolation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pharmacy-isolation")>()),
  patientAccessSetsForSession: async (_db: unknown, pharmacy: string) => ({
    served: new Set(pharmacy === "a" ? ["p1", "p2"] : ["foreign"]),
    anyTx: new Set(["p1", "p2", "foreign"]),
    excluded: new Set(["excluded"]),
    accessTableEnforced: true,
  }),
}));

function patient(id: string, patch: Partial<PatientStatusRow> = {}): PatientStatusRow {
  return {
    patient_id: id,
    patient_name: `Person ${id}`,
    insurance_card_number: `00${id}`,
    national_id: null,
    phone: null,
    review_status: "ok",
    is_favorite: false,
    is_archived: false,
    is_follow_up_suspended: false,
    follow_up_suspension_reason: null,
    current_cycle_id: null,
    current_cycle_status: null,
    current_cycle_started_at: null,
    next_due_date: null,
    remaining_days: null,
    active_tracks_count: 0,
    tracks: [],
    last_pharmacy_id: null,
    last_pharmacy_name: null,
    last_dispensing_date: null,
    pharmacy_count: 1,
    is_shared: false,
    ...patch,
  };
}

// A capped, projection-aware read-only database double. No writes or production data.
function database(tables: Record<string, any[]>, cap = 2) {
  const calls: { table: string; fields: string; count: boolean; from: number }[] = [];
  return {
    calls,
    from(table: string) {
      let rows = [...(tables[table] ?? [])],
        fields = "",
        exact = false;
      const query = {
        select(value: string, options?: { count?: string }) {
          fields = value;
          exact = options?.count === "exact";
          return query;
        },
        eq(key: string, value: unknown) {
          rows = rows.filter((r) => r[key] === value);
          return query;
        },
        in(key: string, values: unknown[]) {
          rows = rows.filter((r) => values.includes(r[key]));
          return query;
        },
        order(key: string) {
          rows.sort((a, b) => String(a[key]).localeCompare(String(b[key])));
          return query;
        },
        async range(from: number, to: number) {
          calls.push({ table, fields, count: exact, from });
          const data = rows.slice(from, from + Math.min(cap, to - from + 1)).map((row) =>
            Object.fromEntries(
              fields.split(",").map((part) => {
                const [alias, expression] = part.trim().split(":");
                if (!expression) return [alias, row[alias]];
                const [column, key] = expression.split("->");
                return [alias, row[column]?.[key] ?? null];
              }),
            ),
          );
          return { data, error: null, count: exact ? rows.length : null };
        },
      };
      return query;
    },
  };
}

afterEach(() => vi.useRealTimers());
describe("paged beneficiary reads", () => {
  it("returns every matching patient exactly once, not just the first locally loaded subset", async () => {
    const rows = Array.from({ length: 97 }, (_, i) => patient(String(i)));
    let cursor: { offset: number; version?: string } | null = { offset: 0 };
    const ids: string[] = [];
    while (cursor) {
      const page = await patientStatusPage(
        rows,
        { view: "patients", q: "", filter: "all", ...cursor },
        true,
      );
      expect(page.rows.length).toBeLessThanOrEqual(30);
      expect(page.matched).toBe(97);
      ids.push(...page.rows.map((r) => r.patient_id));
      cursor = page.next;
    }
    expect(ids).toEqual(selectPatientList(rows, "", "all").map((r) => r.patient_id));
    expect(new Set(ids).size).toBe(97);
  });
  it("searches archived beneficiaries and previous cards beyond the first page in both views", async () => {
    const rows = Array.from({ length: 90 }, (_, i) => patient(String(i)));
    rows[89] = patient("89", {
      is_archived: true,
      insurance_cards: [{ card_number: "000987654", status: "previous" }],
    });
    for (const view of ["patients", "dashboard"] as const) {
      const page = await patientStatusPage(
        rows,
        { view, q: "000987654", filter: "active", offset: 0 },
        true,
      );
      expect(page.rows.map((r) => r.patient_id)).toEqual(["89"]);
      expect(page.total).toBe(90);
      expect(page.matched).toBe(1);
    }
    expect(selectPatientList(rows, "", "archived").map((r) => r.patient_id)).toEqual(["89"]);
    expect(selectPatientList(rows, "", "all")).toHaveLength(89);
  });
  it("rejects combining pages from different versions and restarts from a fresh first page", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => patient(String(i)));
    const data = { view: "patients" as const, q: "", filter: "all" as const, offset: 0 };
    const first = await patientStatusPage(rows, data, true);
    rows[0] = { ...rows[0], special_treatments_count: 2 };
    await expect(patientStatusPage(rows, { ...data, ...first.next! }, true)).rejects.toThrow(
      "تغيرت القائمة",
    );
    expect((await patientStatusPage(rows, data, true)).version).not.toBe(first.version);
  });
  it("keeps existing due windows, priority, phone and suspension rules", () => {
    const rows = [-51, -4, -3, -2, -1, 0, 1, 3, 4].map((days) =>
      patient(String(days), { remaining_days: days }),
    );
    expect(selectPatientList(rows, "", "all").map((r) => r.remaining_days)).toEqual([
      -3, -2, -1, 0, 1, 3, 4,
    ]);
    expect(selectDashboardPatients(rows, "", "active", true).map((r) => r.remaining_days)).toEqual([
      -1, -2, 0, 1, 3, 4,
    ]);
    expect(selectPatientList(rows, "", "overdue")).toHaveLength(4);
    rows.push(patient("review", { review_status: "needs_review", phone: "123", is_shared: true }));
    rows.push(
      patient("suspended", { is_follow_up_suspended: true, remaining_days: -1, phone: "123" }),
    );
    expect(dashboardPatientStats(rows)).toEqual({
      total: 11,
      review: 1,
      partial: 0,
      overdue: 4,
      due: 3,
      shared: 1,
      withPhone: 1,
      noPhone: 9,
    });
    expect(
      selectPatientList([patient("partial", { current_cycle_status: "Partial" })], "", "partial"),
    ).toHaveLength(1);
  });
  it("recalculates PHIF display dates on the Libya calendar without changing stored dates", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T22:01:00Z"));
    const original = patient("p", {
      tracks: [{ status: "PHIF", next_due_date: "2026-12-19", remaining_days: 1 }],
      phif_due_summaries: [{ next_due_date: "2026-12-19", item_count: 2, days_until_due: 1 }],
    });
    expect(currentPatientRows([original])[0].remaining_days).toBe(0);
    expect(original.tracks?.[0].remaining_days).toBe(1);
  });
});

describe("lightweight exact status projection", () => {
  const invoices = [
    {
      id: "i1",
      patient_id: null,
      insurance_card_number: "old",
      pharmacy_id: "a",
      dispensing_date: "2026-11-01",
      invoice_key: "1",
    },
    {
      id: "i2",
      patient_id: "p1",
      insurance_card_number: "new",
      pharmacy_id: "a",
      dispensing_date: "2026-12-01",
      invoice_key: "2",
    },
  ];
  const items = invoices.map((invoice, i) => ({
    id: String(i),
    phif_invoice_id: invoice.id,
    phif_item_id: "m1",
    active_ingredient: "Medicine",
    strength: "10MG",
    brand: "Brand",
    quantity: 28,
    source_classification: "phif",
    metadata: { dosage_form: "TABS", largeUnusedValue: "unused" },
    phif_financial_fields: { privateCost: 10 },
  }));
  it("keeps exact profile results while omitting finance and unnecessary metadata, counting only the first page", async () => {
    const db = database({ phif_invoice_items: items }, 1);
    const light = await loadPhifStatusItems(db, ["i1", "i2"], false);
    expect(buildPhifMedicationProfileFromRows(invoices, light)).toEqual(
      buildPhifMedicationProfileFromRows(invoices, items),
    );
    expect(JSON.stringify(light)).not.toContain("privateCost");
    expect(JSON.stringify(light)).not.toContain("largeUnusedValue");
    expect(db.calls.map((c) => c.count)).toEqual([true, false]);
  });
  it("matches full status results with aliases, care, external dispensing, lower API caps and pharmacy isolation", async () => {
    const tables = {
      v_patient_status: [
        patient("p1", { insurance_card_number: "new" }),
        patient("p2"),
        patient("foreign"),
        patient("excluded"),
      ],
      patient_insurance_cards: [
        { id: "c1", patient_id: "p1", card_number: "old" },
        { id: "c2", patient_id: "p1", card_number: "new" },
      ],
      phif_invoices: [
        ...invoices,
        { id: "outside", patient_id: "p1", pharmacy_id: "b", dispensing_date: "2027-01-01" },
      ],
      phif_invoice_items: [...items, { ...items[0], id: "foreign", phif_invoice_id: "outside" }],
      patient_special_treatments: [
        { id: "t", patient_id: "p1", pharmacy_id: "a", is_deleted: false },
      ],
      external_dispensing_events: [
        {
          id: "e",
          patient_id: "p1",
          pharmacy_id: "a",
          dispensing_date: "2026-12-10",
          is_cancelled: false,
        },
      ],
    };
    const fullDb = database(tables, 1),
      lightDb = database(tables, 1);
    const full = await loadPatientStatusesForPharmacy(fullDb, "a", "صيدلية الترياق الشافي");
    const light = await loadPatientStatusesForPharmacy(lightDb, "a", "صيدلية الترياق الشافي", {
      preparation: false,
    });
    const strip = (rows: any[]) =>
      rows.map(({ phif_preparation_items, phif_preparation_issue, ...rest }) => rest);
    expect(strip(light)).toEqual(strip(full));
    expect(light.map((r) => r.patient_id)).toEqual(["p1", "p2"]);
    expect(light[0].next_due_date).toBe("2027-01-07");
    expect(light[0].special_treatments_count).toBe(1);
    expect(light[0].insurance_cards).toContainEqual({ card_number: "old", status: "previous" });
    expect(
      lightDb.calls.filter((c) => c.table === "patient_insurance_cards" && c.from === 0),
    ).toHaveLength(1);
    expect(lightDb.calls.some((c) => c.table === "phif_report_box_settings")).toBe(false);
    expect(dashboardPatientStats(currentPatientRows(light))).toEqual(
      dashboardPatientStats(currentPatientRows(full)),
    );

    tables.external_dispensing_events[0].is_cancelled = true;
    const cancelled = await loadPatientStatusesForPharmacy(
      database(tables),
      "a",
      "صيدلية الترياق الشافي",
      { preparation: false },
    );
    expect(cancelled[0].next_due_date).toBe("2026-12-29");
    tables.external_dispensing_events[0].is_cancelled = false;
    tables.external_dispensing_events[0].dispensing_date = "2026-11-20";
    const newerInternal = await loadPatientStatusesForPharmacy(
      database(tables),
      "a",
      "صيدلية الترياق الشافي",
      { preparation: false },
    );
    expect(newerInternal[0].next_due_date).toBe("2026-12-29");
    const other = await loadPatientStatusesForPharmacy(database(tables), "b", "صيدلية الأندلس", {
      preparation: false,
    });
    expect(other.map((r) => r.patient_id)).toEqual(["foreign"]);
  });
});
