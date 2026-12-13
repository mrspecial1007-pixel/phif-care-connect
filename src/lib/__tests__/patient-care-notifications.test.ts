import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ loaded: [] as string[], pushes: [] as any[], writes: [] as any[] }));
vi.mock("../reads.functions", () => ({ loadPatientStatusesForPharmacy: async (_db: any, id: string) => {
  state.loaded.push(id);
  return [{ remaining_days: id === "a" ? 0 : 28, active_tracks: [], is_archived: false, is_follow_up_suspended: false }];
} }));
vi.mock("../notifications/push.server", () => ({ pushNotification: async (_sub: any, payload: any) => { state.pushes.push(payload); } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {
  from: (table: string) => {
    const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: table === "pharmacies" ? { name: "test" } : null }),
      insert: async (value: any) => { state.writes.push(value); return { error: null }; },
      then: (resolve: any) => resolve({ data: table === "push_subscriptions" ? ["a", "b"].map(pharmacy_id => ({
        id: pharmacy_id, pharmacy_id, notifications_enabled: true, is_active: true,
        due_today_enabled: true, due_today_time: "12:00:00", quiet_hours_enabled: false,
      })) : [] }) };
    return q;
  },
} }));
import { processScheduledNotifications } from "../notifications/scheduler.server.ts";
it("uses the same scoped eligibility reader per pharmacy, not global raw due tracks", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
  try {
    await processScheduledNotifications();
    expect(state.loaded).toEqual(["a", "b"]);
    expect(state.pushes[0].body).toContain("1");
    expect(state.pushes[1].body).toContain("0");
    expect(state.writes).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});
