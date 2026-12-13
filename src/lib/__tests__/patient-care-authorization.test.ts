import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => ({ inputValidator: (validate: any) => ({
  handler: (fn: any) => (input: any) => fn({ data: validate(input.data) }),
}) }) }));
const state = vi.hoisted(() => ({ session: {} as any, user: null as any, authorized: true, allowed: true, calls: [] as any[] }));
vi.mock("../pharmacy-session.server", () => ({ requirePharmacySession: async () => {
  if (!state.session.pharmacy_id) throw new Error("Unauthorized"); return state.session;
} }));
vi.mock("../pharmacy-isolation", () => ({ TIRYAQ_PHARMACY_NAME: "Tiryaq", authorizePatientForSessionPharmacy: async () => state.authorized }));
vi.mock("../user-management.functions", () => ({ requireTiryaqPermission: async () => { if (!state.allowed) throw new Error("Forbidden"); } }));
vi.mock("../user-permissions", () => ({ hasPermission: () => state.allowed }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: state.user }) }; return q; },
  rpc: async (name: string, args: any) => { state.calls.push({ name, args }); return { data: { ok: true }, error: null }; },
} }));
import { mutatePatientCare } from "../patient-care.functions";
const data = { patient_id: "22222222-2222-4222-8222-222222222222", id: "11111111-1111-4111-8111-111111111111",
  version: 0, kind: "external" as const, operation: "save" as const, values: { dispensing_date: "2026-01-01" } };
beforeEach(() => {
  state.session = { pharmacy_id: "own", pharmacy_name: "Tiryaq", session: { data: { user_id: "actor", user_role: "admin" } } };
  state.user = { role: "admin", permissions: {} }; state.authorized = true; state.allowed = true; state.calls = [];
});
describe("patient care authorization", () => {
  it("derives pharmacy and actor from server session", async () => {
    await mutatePatientCare({ data });
    expect(state.calls[0].args.p_pharmacy_id).toBe("own");
    expect(state.calls[0].args.p_actor).toBe("actor");
  });
  it("rejects a forged pharmacy field", async () => {
    expect(() => mutatePatientCare({ data: { ...data, pharmacy_id: "other" } as any })).toThrow();
    expect(state.calls).toHaveLength(0);
  });
  it.each(["patient", "permission", "disabled", "session"])("blocks %s failure without writes", async mode => {
    if (mode === "patient") state.authorized = false;
    if (mode === "permission") state.allowed = false;
    if (mode === "disabled") state.user = null;
    if (mode === "session") state.session = {};
    await expect(mutatePatientCare({ data })).rejects.toThrow(); expect(state.calls).toHaveLength(0);
  });
  it("preserves Andalus pharmacy-session authorization without requiring Tiryaq login", async () => {
    state.session = { pharmacy_id: "andalus", pharmacy_name: "Andalus", session: { data: {} } };
    await mutatePatientCare({ data }); expect(state.calls[0].args.p_pharmacy_id).toBe("andalus");
  });
});
