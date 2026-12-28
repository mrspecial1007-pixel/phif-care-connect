// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PatientCard } from "@/components/PatientCard";
import type { PatientStatusRow } from "../queries";

vi.mock("@/lib/queries", () => ({ useSession: () => ({ data: { unlocked: true, pharmacy: { id: "isolated", name: "صيدلية الترياق الشافي" } } }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/dispensing.functions", () => ({ upsertPatient: vi.fn() }));
vi.mock("@/components/DashboardNavigation", () => ({ PatientProfileLink: ({ children, patientId: _patientId, ...props }: any) => <a href="#profile" {...props}>{children}</a> }));
vi.mock("@/components/PhoneSheet", () => ({ PhoneSheet: () => null }));
vi.mock("@/components/DispenseFlow", () => ({ DispenseDialog: () => null, RemainingConfirmDialog: () => null }));
vi.mock("@/components/PatientCareSheet", () => ({ PatientCareSheet: ({ patientId }: any) => <div role="dialog" aria-label="العلاجات الخاصة">{patientId}</div> }));

afterEach(cleanup);
function row(count: number): PatientStatusRow {
  return { patient_id: "isolated-patient", patient_name: "مستفيد اختبار", remaining_days: -1,
    special_treatments_count: count, tracks: [], review_status: "ok", current_cycle_status: "Waiting" } as unknown as PatientStatusRow;
}
describe("special-treatment patient card", () => {
  it("opens treatments directly, retains overdue styling, then removes the button and tint when the last treatment is removed", async () => {
    const client = new QueryClient();
    window.location.hash = "";
    const view = render(<QueryClientProvider client={client}><PatientCard row={row(2)} /></QueryClientProvider>);
    const button = screen.getByRole("button", { name: /^العلاجات الخاصة \(2\)$/ });
    expect(view.container.querySelector('.border-r-destructive')).not.toBeNull();
    expect(view.container.querySelector('.bg-special-treatment-muted')).not.toBeNull();
    expect(view.container.querySelector('.ring-special-treatment\\/30')).not.toBeNull();
    await userEvent.setup().click(button);
    expect(screen.getByRole("dialog", { name: "العلاجات الخاصة" }).textContent).toBe("isolated-patient");
    expect(window.location.hash).not.toBe("#profile");
    view.rerender(<QueryClientProvider client={client}><PatientCard row={row(0)} /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: /العلاجات الخاصة/ })).toBeNull();
    expect(view.container.querySelector('.bg-special-treatment-muted')).toBeNull();
    expect(view.container.querySelector('.border-r-destructive')).not.toBeNull();
    client.clear();
  });
  it("does not show or fetch a treatments sheet on cards with no treatments", () => {
    const client = new QueryClient(); render(<QueryClientProvider client={client}><PatientCard row={row(0)} /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: /العلاجات الخاصة/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull(); client.clear();
  });
});