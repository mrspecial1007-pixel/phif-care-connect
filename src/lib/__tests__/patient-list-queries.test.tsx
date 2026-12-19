// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDashboardPatientStats, usePatientStatusPages } from "../patient-list.queries";
import { watchPatientCalendar } from "../patient-cache.helpers";
import { DashboardPage } from "@/routes/index";

const mock = vi.hoisted(() => ({
  stats: vi.fn(),
  page: vi.fn(),
  preparation: vi.fn(),
  session: {
    unlocked: true,
    pharmacy: { id: "a", name: "pharmacy" },
    user: { id: "u", role: "admin", permissions: [] as string[] },
  },
}));
vi.mock("../patient-list.functions", () => ({
  getDashboardPatientStats: mock.stats,
  getPatientStatusPage: mock.page,
}));
vi.mock("../queries", () => ({
  useSession: () => ({ data: mock.session, isError: false }),
  usePatientStatuses: mock.preparation,
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => options,
  useLocation: () => ({}),
}));
vi.mock("@/components/AppShell", () => ({ Gate: ({ children }: any) => children }));
vi.mock("@/components/PatientCard", () => ({
  PatientCard: ({ row }: any) => <div>{row.patient_name}</div>,
}));
vi.mock("@/components/PhifPreparationList", () => ({ PhifPreparationList: () => null }));
vi.mock("@/components/DashboardNavigation", () => ({
  DashboardVisitProvider: ({ children }: any) => children,
  useDashboardVisit: () => ({
    view: {
      q: "",
      filter: "active",
      preparationMode: "single",
      preparationFrom: "2026-12-19",
      preparationTo: "2026-12-19",
    },
    update: () => {},
    recordListPosition: () => {},
    restoreWindow: () => {},
  }),
}));
const clients: QueryClient[] = [];
const stats = {
  total: 42,
  shared: 0,
  overdue: 1,
  due: 2,
  partial: 0,
  review: 0,
  withPhone: 40,
  noPhone: 2,
};
const page = {
  rows: [{ patient_id: "p1", patient_name: "Person" }],
  total: 42,
  matched: 42,
  version: "v",
  next: null,
};
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  mock.preparation.mockReturnValue({ data: undefined, isLoading: false });
  return {
    client,
    wrapper: ({ children }: any) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((c) => c.clear());
  vi.useRealTimers();
  vi.resetAllMocks();
  mock.session.pharmacy.id = "a";
  mock.session.user.permissions = [];
});

it("shows statistics independently of the pending list, with skeletons instead of false zeros", async () => {
  let resolveStats!: (value: typeof stats) => void;
  mock.stats.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveStats = resolve;
      }),
  );
  mock.page.mockImplementation(() => new Promise(() => {}));
  const { wrapper } = setup();
  render(<DashboardPage />, { wrapper });
  expect(screen.getAllByLabelText("جاري تحميل الإحصائيات")).toHaveLength(8);
  expect(screen.queryByText("0")).toBeNull();
  expect(mock.stats).toHaveBeenCalledTimes(1);
  expect(mock.page).toHaveBeenCalledTimes(1);
  await act(async () => resolveStats(stats));
  await waitFor(() => expect(screen.getByText("42")).toBeTruthy());
  expect(screen.getByText("جاري التحميل…")).toBeTruthy();
  expect(screen.queryAllByLabelText("جاري تحميل الإحصائيات")).toHaveLength(0);
  expect(mock.preparation).toHaveBeenCalledWith(false);
});
it("reuses fresh cache on remount and preserves valid results on failed refresh", async () => {
  mock.stats.mockResolvedValue(stats);
  mock.page.mockResolvedValue(page);
  const { client, wrapper } = setup();
  const hook = () => ({
    stats: useDashboardPatientStats(),
    list: usePatientStatusPages("patients", "", "all"),
  });
  const first = renderHook(hook, { wrapper });
  await waitFor(() => expect(first.result.current.list.isSuccess).toBe(true));
  first.unmount();
  const second = renderHook(hook, { wrapper });
  expect(second.result.current.stats.data?.total).toBe(42);
  expect(mock.stats).toHaveBeenCalledTimes(1);
  expect(mock.page).toHaveBeenCalledTimes(1);
  mock.stats.mockRejectedValue(new Error("offline"));
  mock.page.mockRejectedValue(new Error("offline"));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["patient_status"] });
  });
  await waitFor(() => expect(second.result.current.list.isError).toBe(true));
  expect(second.result.current.stats.data?.total).toBe(42);
  expect(second.result.current.list.data?.pages[0].rows).toEqual(page.rows);
});
it("fetches the next page only on demand and debounces global search", async () => {
  mock.page.mockResolvedValue({ ...page, next: { offset: 30, version: "v" } });
  const { wrapper } = setup();
  const view = renderHook(({ q }) => usePatientStatusPages("patients", q, "all"), {
    wrapper,
    initialProps: { q: "" },
  });
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  expect(mock.page).toHaveBeenCalledTimes(1);
  await act(async () => {
    await view.result.current.fetchNextPage();
  });
  expect(mock.page.mock.calls[1][0].data).toMatchObject({ offset: 30, version: "v" });
  view.rerender({ q: "a" });
  view.rerender({ q: "ab" });
  view.rerender({ q: "abc" });
  expect(mock.page).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(mock.page).toHaveBeenCalledTimes(3));
  expect(mock.page.mock.calls[2][0].data).toMatchObject({ q: "abc", offset: 0 });
});
it("does not reuse another pharmacy or permission scope and does not load disabled lists", async () => {
  mock.page.mockResolvedValue(page);
  const { wrapper } = setup();
  const view = renderHook(({ enabled }) => usePatientStatusPages("patients", "", "all", enabled), {
    wrapper,
    initialProps: { enabled: false },
  });
  expect(mock.page).not.toHaveBeenCalled();
  view.rerender({ enabled: true });
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  mock.page.mockImplementation(() => new Promise(() => {}));
  mock.session.pharmacy.id = "b";
  view.rerender({ enabled: true });
  expect(view.result.current.data).toBeUndefined();
  expect(mock.page).toHaveBeenCalledTimes(2);
  mock.session.user.permissions = ["changed"];
  view.rerender({ enabled: true });
  expect(view.result.current.data).toBeUndefined();
  expect(mock.page).toHaveBeenCalledTimes(3);
});
it("existing mutation-prefix and Libya-midnight invalidations cover stats and every list page", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-18T21:59:59Z"));
  const { client } = setup();
  const keys = [
    ["patient_status", "scope", "stats"],
    ["patient_status", "scope", "pages", "patients", "", "all"],
  ];
  for (const key of keys) client.setQueryData(key, { data: true });
  await client.invalidateQueries({ queryKey: ["patient_status"] });
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  for (const key of keys) client.setQueryData(key, { data: true });
  const stop = watchPatientCalendar(client);
  await vi.advanceTimersByTimeAsync(1100);
  for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  stop();
});
