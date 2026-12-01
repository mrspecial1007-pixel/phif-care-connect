import { describe, expect, it } from "vitest";
import { cockpitPatientLists, cockpitSyncStopped } from "../cockpit.helpers";
import type { PatientStatusRow } from "../queries";

describe("cockpit saved-data rules", () => {
  it("warns after 24 hours without a successful sync", () => {
    const at = "2026-11-27T00:00:00Z";
    expect(cockpitSyncStopped(at, Date.parse(at) + 24 * 60 * 60 * 1000)).toBe(true);
    expect(cockpitSyncStopped(at, Date.parse(at) + 24 * 60 * 60 * 1000 - 1)).toBe(false);
    expect(cockpitSyncStopped(null)).toBeNull();
  });
  it("includes today through three days and retains phone numbers", () => {
    const row = (id: string, due: string) => ({ patient_id: id, patient_name: id,
      phone: "0912345678", next_due_date: due, tracks: [], is_archived: false,
      is_follow_up_suspended: false }) as PatientStatusRow;
    const result = cockpitPatientLists([row("today", "2026-11-27"), row("3days", "2026-11-30"),
      row("later", "2026-12-01"), row("late", "2026-11-26"),
      { ...row("suspended", "2026-11-28"), is_follow_up_suspended: true }], "2026-11-27", "2026-11-30");
    expect(result.due.map(p => p.patient_id)).toEqual(["today", "3days"]);
    expect(result.due[0]?.phone).toBe("0912345678");
    expect(result.overdue.map(p => p.patient_id)).toEqual(["late"]);
  });
});