// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, renderHook, waitFor, fireEvent, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePatientDueTracks, usePatientStatuses } from "../queries";
import { QuickSearchFab } from "@/components/QuickSearchFab";
import { DispenseDialog, RemainingConfirmDialog } from "@/components/DispenseFlow";

const mocks = vi.hoisted(() => ({ due: vi.fn(async (): Promise<any[]> => []), list: vi.fn(async (): Promise<any[]> => []),
  save: vi.fn(async () => ({ ok: true })), error: vi.fn(), path: "/activity" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/auth.functions", () => ({ currentSession: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useLocation: () => ({ pathname: mocks.path }), useNavigate: () => vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/dispensing.functions", () => ({ recordDispensing: mocks.save }));
vi.mock("sonner", () => ({ toast: { error: mocks.error, success: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/reads.functions", () => ({ listPatientStatuses: mocks.list, getPatientDueTracks: mocks.due,
  getPatient: vi.fn(), getPatientHistory: vi.fn(), getPatientManualArchive: vi.fn(), getPatientTimeline: vi.fn(), listDispensingTransactions: vi.fn() }));
const clients: QueryClient[] = [];
function setup() {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(c);
  c.setQueryDefaults(["session"], { staleTime: Infinity });
  c.setQueryData(["session"], { unlocked: true, pharmacy: { id: "a", name: "pharmacy" }, user: { id: "u", role: "admin" } });
  return { c, wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={c}>{children}</QueryClientProvider> };
}
afterEach(() => { cleanup(); clients.splice(0).forEach(c => c.clear()); vi.clearAllMocks(); mocks.path = "/activity"; });
it("mounting 100 closed pairs of dispensing dialogs makes zero due-track requests", () => {
  const { wrapper } = setup();
  render(<>{Array.from({ length: 100 }, (_, i) => <div key={i}><DispenseDialog patientId={String(i)} open={false} onOpenChange={() => {}} /><RemainingConfirmDialog patientId={String(i)} open={false} onOpenChange={() => {}} /></div>)}</>, { wrapper });
  expect(mocks.due).not.toHaveBeenCalled();
});
it("fetches on opening and rechecks on reopening, with no closed-window reads", async () => {
  const { wrapper } = setup(); const view = renderHook(({ open }) => usePatientDueTracks("p", open), { wrapper, initialProps: { open: false } });
  expect(mocks.due).not.toHaveBeenCalled(); view.rerender({ open: true });
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true)); expect(mocks.due).toHaveBeenCalledTimes(1);
  view.rerender({ open: false }); expect(mocks.due).toHaveBeenCalledTimes(1);
  view.rerender({ open: true }); await waitFor(() => expect(mocks.due).toHaveBeenCalledTimes(2));
});
it("does not read the list for a closed or hidden quick search", () => {
  const { wrapper } = setup(); const view = render(<QuickSearchFab />, { wrapper });
  expect(mocks.list).not.toHaveBeenCalled(); mocks.path = "/patients"; view.rerender(<QuickSearchFab />);
  expect(screen.queryByRole("button", { name: "بحث سريع" })).toBeNull(); expect(mocks.list).not.toHaveBeenCalled();
});
it("quick search reuses the complete cached list including matches past the visible page", async () => {
  const { wrapper } = setup();
  const rows = Array.from({ length: 150 }, (_, i) => ({ patient_id: String(i), patient_name: i === 149 ? "Last Beneficiary" : `Person ${i}` }));
  mocks.list.mockResolvedValueOnce(rows as never);
  const list = renderHook(() => usePatientStatuses(), { wrapper });
  await waitFor(() => expect(list.result.current.data).toHaveLength(150));
  render(<QuickSearchFab />, { wrapper }); fireEvent.click(screen.getByRole("button", { name: "بحث سريع" }));
  fireEvent.change(screen.getByPlaceholderText("ابحث بالاسم أو رقم البطاقة أو الهاتف…"), { target: { value: "Last Beneficiary" } });
  expect(screen.getByText("Last Beneficiary")).toBeTruthy(); expect(mocks.list).toHaveBeenCalledTimes(1);
});
it("opens a fresh quick search with one complete-list read", async () => {
  const { wrapper } = setup(); render(<QuickSearchFab />, { wrapper });
  expect(mocks.list).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "بحث سريع" }));
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(1));
});
it("does not write when fresh eligibility changed; keeps the form and requires a new review", async () => {
  const tracks = [{ id: "t", next_due_date: "2026-12-10", status: "Waiting" }];
  mocks.due.mockResolvedValueOnce(tracks).mockResolvedValueOnce([{ ...tracks[0], next_due_date: "2026-12-20" }]);
  const { wrapper } = setup(); render(<DispenseDialog patientId="p" open onOpenChange={() => {}} />, { wrapper });
  await waitFor(() => expect(mocks.due).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: /نعم، اكتمل/ }));
  fireEvent.click(screen.getByRole("button", { name: /متابعة/ }));
  fireEvent.click(screen.getByRole("button", { name: "تأكيد تسجيل الصرف" }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalled());
  expect(mocks.save).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /متابعة/ })).toBeTruthy();
});
it("writes only after a successful fresh read and invalidates the scoped list", async () => {
  mocks.due.mockResolvedValue([]);
  const { wrapper, c } = setup(), invalidation = vi.spyOn(c, "invalidateQueries");
  const close = vi.fn(); render(<DispenseDialog patientId="p" open onOpenChange={close} />, { wrapper });
  await waitFor(() => expect(c.getQueryCache().find({ queryKey: ["patient_due_tracks", "p"], exact: false })?.state.status).toBe("success"));
  fireEvent.click(screen.getByRole("button", { name: /نعم، اكتمل/ }));
  fireEvent.click(screen.getByRole("button", { name: /متابعة/ }));
  fireEvent.click(screen.getByRole("button", { name: "تأكيد تسجيل الصرف" }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.due.mock.invocationCallOrder[1]).toBeLessThan(mocks.save.mock.invocationCallOrder[0]);
  await waitFor(() => expect(close).toHaveBeenCalledWith(false));
  expect(invalidation).toHaveBeenCalledWith({ queryKey: ["patient_status"] });
});
it("a failed fresh read cannot close or save the remaining-dispense dialog", async () => {
  const { wrapper, c } = setup(), close = vi.fn();
  render(<RemainingConfirmDialog patientId="p" open onOpenChange={close} />, { wrapper });
  await waitFor(() => expect(c.getQueryCache().find({ queryKey: ["patient_due_tracks", "p"], exact: false })?.state.status).toBe("success"));
  mocks.due.mockRejectedValueOnce(new Error("network"));
  fireEvent.click(screen.getByRole("button", { name: "نعم" }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalled());
  expect(close).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
});
