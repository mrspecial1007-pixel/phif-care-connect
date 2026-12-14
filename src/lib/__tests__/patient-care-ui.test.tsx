// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PatientCareSheet } from "@/components/PatientCareSheet";

const fixture = vi.hoisted(() => ({ treatments: [] as any[], events: [] as any[],
  available: true, allowed: true, failRead: false, failSave: "", calls: [] as any[] }));
vi.mock("@/lib/queries", () => ({
  useSession: () => ({ data: { unlocked: true, pharmacy: { id: "pharmacy", name: "صيدلية الترياق الشافي" },
    user: { role: "employee", permissions: { dispensing_write: fixture.allowed } } } }),
  usePatientDueTracks: () => ({ data: [{ next_due_date: "2026-12-29" }] }),
}));
vi.mock("@/lib/patient-care.functions", () => ({
  getPatientCare: vi.fn(async () => {
    if (fixture.failRead) throw new Error("read failed");
    return { available: fixture.available, treatments: [...fixture.treatments], events: [...fixture.events] };
  }),
  mutatePatientCare: vi.fn(async ({ data }: any) => {
    fixture.calls.push(data);
    if (fixture.failSave) throw new Error(fixture.failSave);
    const rows = data.kind === "treatment" ? fixture.treatments : fixture.events;
    const index = rows.findIndex(r => r.id === data.id);
    if (data.operation === "remove") {
      if (data.kind === "treatment") rows.splice(index, 1);
      else rows[index] = { ...rows[index], is_cancelled: true, version: data.version + 1 };
    } else {
      const next = { ...data.values, id: data.id, version: data.version + 1, patient_id: "patient", is_cancelled: false };
      if (index === -1) rows.push(next); else rows[index] = next;
    }
    return {};
  }),
}));

let client: QueryClient;
function open(mode: "treatment" | "external" = "treatment", initialEvent?: any) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(<QueryClientProvider client={client}><PatientCareSheet patientId="patient" patientName="مستفيد اختبار معزول" mode={mode} initialEvent={initialEvent} onClose={vi.fn()} /></QueryClientProvider>);
  return { user: userEvent.setup(), invalidate };
}
async function addTreatment(user: ReturnType<typeof userEvent.setup>, name = "علاج اختبار") {
  await user.click(await screen.findByRole("button", { name: /^إضافة علاج$/ }));
  await user.type(screen.getByLabelText("اسم الدواء"), name);
}
const treatment = { id: "existing-treatment", version: 3, medicine_name: "علاج محفوظ", strength: "8 MG", manufacturer: "شركة اختبار", treatment_type: "additional", alternative_for: null, notes: null };
const event = { id: "existing-external", version: 4, patient_id: "patient", dispensing_date: "2026-11-01", pharmacy_name: "صيدلية اختبار", notes: null, is_cancelled: false };
beforeEach(() => { fixture.treatments = []; fixture.events = []; fixture.calls = []; fixture.available = true; fixture.allowed = true; fixture.failRead = false; fixture.failSave = ""; });
afterEach(() => { cleanup(); client?.clear(); });

describe("patient-care interface with isolated service responses", () => {
  it("saves an additional treatment, clears the hidden replacement target and refreshes patient reads", async () => {
    const { user, invalidate } = open();
    await addTreatment(user);
    await user.selectOptions(screen.getByLabelText("النوع"), "alternative");
    await user.type(screen.getByLabelText("العلاج المستبدل"), "علاج قديم");
    await user.selectOptions(screen.getByLabelText("النوع"), "additional");
    expect(screen.queryByLabelText("العلاج المستبدل")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await screen.findByRole("button", { name: "تعديل العلاج" });
    expect(fixture.calls[0]).toMatchObject({ kind: "treatment", operation: "save", version: 0, values: { medicine_name: "علاج اختبار", alternative_for: null } });
    expect(fixture.calls[0].id).toMatch(/^[0-9a-f-]{36}$/);
    for (const key of ["patient_care", "patient", "patient_history", "patient_due_tracks", "patient_status", "patient_phif_medication_profile"]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
    }
  });
  it("requires a replacement target, then saves an alternative", async () => {
    const { user } = open(); await addTreatment(user);
    await user.selectOptions(screen.getByLabelText("النوع"), "alternative");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    expect(fixture.calls).toHaveLength(0);
    await user.type(screen.getByLabelText("العلاج المستبدل"), "العلاج الأصلي");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await waitFor(() => expect(fixture.calls).toHaveLength(1));
    expect(fixture.calls[0].values).toMatchObject({ treatment_type: "alternative", alternative_for: "العلاج الأصلي" });
  });
  it("edits with the saved id/version and removes the last treatment only after confirmation", async () => {
    fixture.treatments = [treatment]; const { user } = open();
    await user.click(await screen.findByRole("button", { name: "تعديل العلاج" }));
    await user.clear(screen.getByLabelText("التركيز")); await user.type(screen.getByLabelText("التركيز"), "16 MG");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await user.click(await screen.findByRole("button", { name: /^حذف العلاج$/ }));
    expect(fixture.calls).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "تأكيد حذف العلاج" }));
    await screen.findByText("لا توجد علاجات خاصة مسجلة");
    expect(fixture.calls[0]).toMatchObject({ id: treatment.id, version: 3 });
    expect(fixture.calls[1]).toMatchObject({ id: treatment.id, version: 4, operation: "remove", kind: "treatment" });
  });
  it("retains the form and stable UUID when a save fails and is retried", async () => {
    fixture.failSave = "connection failed"; const { user } = open(); await addTreatment(user);
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await screen.findByRole("alert");
    expect((screen.getByLabelText("اسم الدواء") as HTMLInputElement).value).toBe("علاج اختبار");
    fixture.failSave = "";
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await screen.findByRole("button", { name: "تعديل العلاج" });
    expect(fixture.calls[0].id).toBe(fixture.calls[1].id);
    expect(fixture.calls[1].version).toBe(0);
  });
  it("shows version-conflict errors without overwriting or closing the record", async () => {
    fixture.treatments = [treatment]; fixture.failSave = "تغير السجل؛ أعد تحميل البيانات قبل الحفظ";
    const { user } = open(); await user.click(await screen.findByRole("button", { name: "تعديل العلاج" }));
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("تغير السجل");
    expect(fixture.treatments[0].version).toBe(3);
  });
  it("records full external dispensing with no item quantities and uses the external mutation for edits/cancellation", async () => {
    const { user } = open("external");
    await user.click(await screen.findByRole("button", { name: "تسجيل صرف خارجي" }));
    await user.clear(screen.getByLabelText("تاريخ الصرف"));
    await user.type(screen.getByLabelText("تاريخ الصرف"), "2026-11-01");
    await user.type(screen.getByLabelText("اسم الصيدلية (اختياري)"), "صيدلية اختبار");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await user.click(await screen.findByRole("button", { name: "تعديل الصرف الخارجي" }));
    await user.type(screen.getByLabelText("الملاحظات (اختياري)"), "تعديل الملاحظات");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await user.click(await screen.findByRole("button", { name: /^إلغاء الصرف الخارجي$/ }));
    await user.click(screen.getByRole("button", { name: "تأكيد إلغاء الصرف" }));
    await screen.findByText("صرف خارجي ملغى");
    expect(fixture.calls.map(c => [c.kind, c.operation, c.version])).toEqual([["external", "save", 0], ["external", "save", 1], ["external", "remove", 2]]);
    expect(fixture.calls[0].id).toBe(fixture.calls[2].id);
    expect(Object.keys(fixture.calls[0].values).sort()).toEqual(["dispensing_date", "notes", "pharmacy_name"]);
  });
  it("opens a history event for editing using its real external id and saved version", async () => {
    fixture.events = [event]; const { user } = open("external", event);
    await screen.findByLabelText("تاريخ الصرف");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    await waitFor(() => expect(fixture.calls).toHaveLength(1));
    expect(fixture.calls[0]).toMatchObject({ kind: "external", id: event.id, version: 4 });
  });
  it("rejects invalid dates and reports duplicate external dispensing without closing the draft", async () => {
    fixture.failSave = "يوجد تسجيل صرف خارجي لهذا اليوم بالفعل"; const { user } = open("external");
    await user.click(await screen.findByRole("button", { name: "تسجيل صرف خارجي" }));
    await user.clear(screen.getByLabelText("تاريخ الصرف")); await user.type(screen.getByLabelText("تاريخ الصرف"), "9999-01-01");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    expect(fixture.calls).toHaveLength(0);
    await user.clear(screen.getByLabelText("تاريخ الصرف")); await user.type(screen.getByLabelText("تاريخ الصرف"), "2026-11-01");
    await user.click(screen.getByRole("button", { name: /^حفظ$/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("يوجد تسجيل صرف خارجي");
  });
  it("does not expose writing controls without the existing dispensing permission", async () => {
    fixture.allowed = false; fixture.treatments = [treatment]; open();
    await screen.findByText(treatment.medicine_name);
    expect(screen.queryByRole("button", { name: "إضافة علاج" })).toBeNull();
    expect(screen.queryByRole("button", { name: "تعديل العلاج" })).toBeNull();
  });
  it("shows a retry state rather than empty data when the read fails", async () => {
    fixture.failRead = true; open();
    await screen.findByRole("button", { name: "إعادة تحميل البيانات" });
    expect(screen.queryByText("لا توجد علاجات خاصة مسجلة")).toBeNull();
    expect(screen.queryByRole("button", { name: "إضافة علاج" })).toBeNull();
  });
});