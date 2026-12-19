import { createHash } from "node:crypto";
import type { PatientPageInput } from "./patient-list.functions";
import {
  currentPatientRows,
  dashboardPatientStats,
  selectDashboardPatients,
  selectPatientList,
} from "./patient-list.helpers";
import { loadPatientStatusesForPharmacy } from "./reads.functions";
import { TIRYAQ_PHARMACY_NAME } from "./pharmacy-isolation";

async function readContext() {
  const { requirePharmacySession } = await import("./pharmacy-session.server");
  const { supabaseAdmin: admin } = await import("@/integrations/supabase/client.server");
  const context = await requirePharmacySession();
  if (context.pharmacy_name === TIRYAQ_PHARMACY_NAME) {
    const { requireTiryaqPermission } = await import("./user-management.functions");
    await requireTiryaqPermission("patients_read");
  }
  return { ...context, admin };
}

export async function readDashboardPatientStats() {
  const { admin, pharmacy_id, pharmacy_name } = await readContext();
  const rows = await loadPatientStatusesForPharmacy(admin, pharmacy_id, pharmacy_name, {
    preparation: false,
  });
  return dashboardPatientStats(currentPatientRows(rows));
}

export async function readPatientStatusPage(data: PatientPageInput) {
  const { admin, pharmacy_id, pharmacy_name } = await readContext();
  const all = currentPatientRows(
    await loadPatientStatusesForPharmacy(admin, pharmacy_id, pharmacy_name, { preparation: false }),
  );
  return patientStatusPage(all, data, pharmacy_name === TIRYAQ_PHARMACY_NAME);
}

export async function patientStatusPage(
  rows: Parameters<typeof selectPatientList>[0],
  data: PatientPageInput,
  tiryaq: boolean,
) {
  const selected =
    data.view === "dashboard"
      ? selectDashboardPatients(rows, data.q, data.filter, tiryaq)
      : selectPatientList(rows, data.q, data.filter);
  // A changed snapshot must restart pagination, never silently combine different result sets.
  const version = createHash("sha256").update(JSON.stringify(selected)).digest("hex");
  if (data.offset && data.version !== version)
    throw new Error("تغيرت القائمة؛ أعد تحميلها قبل عرض المزيد");
  const end = Math.min(data.offset + 30, selected.length);
  return {
    rows: selected.slice(data.offset, end),
    matched: selected.length,
    total: rows.length,
    version,
    next: end < selected.length ? { offset: end, version } : null,
  };
}
