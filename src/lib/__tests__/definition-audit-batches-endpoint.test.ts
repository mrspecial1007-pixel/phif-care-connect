import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  getRequest: vi.fn(),
  header: vi.fn(),
  session: vi.fn(),
  run: vi.fn(),
  db: {},
}));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    inputValidator: (validate: (input: unknown) => unknown) => ({
      handler: (handle: (options: any) => Promise<any>) => async (options: any) =>
        handle({ data: validate(options.data) }),
    }),
  }),
}));
vi.mock("@tanstack/react-start/server", () => ({
  getRequest: state.getRequest,
  setResponseHeader: state.header,
}));
vi.mock("../pharmacy-session.server", () => ({ requirePharmacySession: state.session }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: state.db }));
vi.mock("../definition-audit-batches.server", () => ({ runAuthorizedAuditBatch: state.run }));
import { runDefinitionAuditBatchReport } from "../definition-audit.functions";
beforeEach(() => {
  vi.clearAllMocks();
  state.getRequest.mockReturnValue(new Request("https://synthetic.invalid/audit"));
});
it("passes only the opaque checkpoint and real request signal to the authorized server path", async () => {
  await runDefinitionAuditBatchReport({ data: { checkpoint: "opaque" } });
  expect(state.run).toHaveBeenCalledWith(
    state.session,
    state.db,
    "opaque",
    state.getRequest.mock.results[0].value.signal,
  );
  expect(state.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
});
it.each([
  { pharmacyId: "other" },
  { stage: "finalize" },
  { checkpoint: 12 },
  { checkpoint: "x".repeat(11184849) },
])(
  "rejects untrusted scope/stage or oversized payload before accessing the server",
  async (data) => {
    await expect(runDefinitionAuditBatchReport({ data } as any)).rejects.toThrow();
    expect(state.run).not.toHaveBeenCalled();
  },
);
