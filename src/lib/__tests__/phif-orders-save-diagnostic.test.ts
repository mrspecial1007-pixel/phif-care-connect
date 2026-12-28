import { describe, expect, it, vi } from "vitest";
import { completeCloudOrders, diagnoseOrderIdentity, ordersSaveDiagnostic } from "../phif-orders-cloud.server";
import { ordersFixture } from "./fixtures/phif-orders.fixture";

describe("order save diagnostics", () => {
  it("logs only the changed identity on the server and keeps the rejection generic", async () => {
    const report = ordersFixture();
    const order = report.orders.find(o => o.lines.length)!;
    const line = order.lines[0];
    const saved = { line_id: line.id, order_id: order.id, order_number: "ORD_98765",
      order_created_at: order.createdAt, medicine: "Jane Doe", batch: line.batch, cookie: "private-cookie" };
    const db = {
      rpc: vi.fn(async () => ({ error: { code: "P0001", message: "Order line identity changed", details: "private-token" } })),
      from: () => {
        const q = { select: () => q, eq: () => q, in: () => q, order: () => q,
          range: async (from: number) => ({ data: from ? [] : [saved], error: null }),
          maybeSingle: async () => ({ data: null, error: null }) };
        return q;
      },
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(completeCloudOrders(db, "pharmacy", "actor", { id: "op", snapshot_version: 1 }, report))
        .rejects.toThrow(/^تعذر إتمام المزامنة بأمان؛ احتُفظ بالنسخة السابقة. تحقق من حساب المستخدم والاتصال$/);
      expect(db.rpc).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[phif-orders-identity]", {
        operationId: "op", count: 1, truncated: false, conflicts: [{
          orderId: order.id, lineId: line.id, fields: ["order_number", "medicine"],
        }],
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Jane Doe|private-cookie|private-token|ORD_98765|"old"|"new"/);
    } finally { warn.mockRestore(); }
  });
  it("only returns allowlisted error reasons and valid codes", () => {
    expect(ordersSaveDiagnostic({ code: "P0001", message: "Order line identity changed" }))
      .toEqual({ code: "P0001", reason: "Order line identity changed" });
    expect(ordersSaveDiagnostic({ code: "23514", message: "Invalid order line fields" }))
      .toEqual({ code: "23514", reason: "Invalid order line fields" });
    expect(ordersSaveDiagnostic({ code: "secret-token", message: "Order line identity changed: private information" }))
      .toEqual({ code: null, reason: "other" });
    expect(ordersSaveDiagnostic({ code: "PGRST202", message: "session-secret" }))
      .toEqual({ code: "PGRST202", reason: "other" });
    expect(ordersSaveDiagnostic(null)).toEqual({ code: null, reason: "other" });
  });
  it("compares scoped identity fields in bounded pages without exposing their values", async () => {
    const calls: unknown[][] = [];
    const report = { orders: [{ id: "1", number: "ORD_1", createdAt: "2026-12-01T00:00:00Z",
      lines: Array.from({ length: 101 }, (_, i) => ({ id: String(i), medicine: "Private", batch: "A" })) }] };
    const db = { from: () => {
      let ids: string[] = [];
      const query = { select: () => query, eq: (field: string, value: string) => {
        expect([field, value]).toEqual(["pharmacy_id", "pharmacy"]); return query;
      }, in: (_field: string, values: string[]) => { ids = values; calls.push(values); return query; },
      order: () => query, range: async (from: number) => ({ error: null, data: from === 0
        ? ids.filter(id => id === "100").map(line_id => ({ line_id, order_id: "1", order_number: "ORD_1",
          order_created_at: "2026-12-01T02:00:00+02:00", medicine: "Changed", batch: "B" })) : [] }) };
      return query;
    } };
    const conflicts = await diagnoseOrderIdentity(db, "pharmacy", report);
    expect(conflicts).toEqual([{ orderId: "1", lineId: "100", fields: ["medicine", "batch"] }]);
    expect(calls.every(c => c.length <= 100)).toBe(true);
    expect(JSON.stringify(conflicts)).not.toContain("Private");
    expect(JSON.stringify(conflicts)).not.toContain("Changed");
  });
  it("never returns unrelated fields or arbitrary credentials and personal text", async () => {
    const report = { orders: [{ id: "1", number: "ORD_1", createdAt: "2026-12-01T00:00:00Z",
      token: "secret-token", lines: [{ id: "2", medicine: "Jane Doe", batch: "cookie secret", session: "secret-session" }] }] };
    const saved = { line_id: "2", order_id: "3", order_number: "ORD_3", order_created_at: "2026-11-01T00:00:00Z",
      medicine: "John Doe", batch: "Bearer secret", cookie: "secret-cookie" };
    const db = { from: () => {
      const q = { select: () => q, eq: () => q, in: () => q, order: () => q,
        range: async (from: number) => ({ error: null, data: from ? [] : [saved] }) };
      return q;
    } };
    const result = await diagnoseOrderIdentity(db, "pharmacy", report);
    expect(result).toEqual([{ orderId: "1", lineId: "2", fields: ["order_id", "order_number", "medicine", "batch", "order_created_at"] }]);
    expect(JSON.stringify(result)).not.toMatch(/Jane|John|cookie|secret|session|Bearer/);
  });
});
