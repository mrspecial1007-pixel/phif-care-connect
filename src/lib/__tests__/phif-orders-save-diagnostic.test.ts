import { describe, expect, it } from "vitest";
import { ordersSaveDiagnostic } from "../phif-orders-cloud.server";

describe("order save diagnostics", () => {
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
});
