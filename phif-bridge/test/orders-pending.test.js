import test from "node:test";
import assert from "node:assert/strict";
import { readCompletePhifOrders } from "../phif/orders.js";
import { order10972Html } from "./fixtures/order-10972.js";

const order = (id, status) => ({ id, status, order_id: `ORD_242_266_${id}`,
  pharmacies_id: 242, pharmacy_branch_id: 266, created_at: "2026-11-11T11:35:00Z" });
function client(rows, html = order10972Html) {
  const paths = [];
  return { paths, getJson: async () => ({ ok: true,
    json: { data: rows, recordsTotal: rows.length, recordsFiltered: rows.length } }),
  getHtml: async path => { paths.push(path); return { ok: true, status: 200, text: html }; } };
}

test("pending order remains in complete central report without any details request", async () => {
  const c = client([order(11730, "قيد الانتظار")]);
  const report = await readCompletePhifOrders(c, "242");
  assert.deepEqual(c.paths, []);
  assert.equal(report.complete, true);
  assert.equal(report.totalOrders, 1);
  assert.deepEqual(report.orders[0], { id: "11730", number: "ORD_242_266_11730",
    status: "قيد الانتظار", createdAt: "2026-11-11T11:35:00.000Z", lines: [], detailError: null });
});

test("observed list badge skips details for any pending order while preserving its header", async () => {
  // Exact badge markup from the supplied list; no page credentials retained.
  const status = '<span class="badge bg-warning" style="font-size: 12px; padding: 5px 10px;">قيد الانتظار</span>';
  const c = client([order(987654, status)]);
  const report = await readCompletePhifOrders(c, "242");
  assert.equal(report.complete, true);
  assert.deepEqual(c.paths, []);
  assert.equal(report.orders[0].status, "قيد الانتظار");
  assert.equal(report.orders[0].id, "987654");
  assert.equal(report.orders[0].number, "ORD_242_266_987654");
  assert.equal(report.orders[0].createdAt, "2026-11-11T11:35:00.000Z");
});

test("unknown, contradictory and nonpending badges never bypass detail validation", async () => {
  for (const status of [
    '<span class="badge bg-warning">unknown</span>',
    '<span class="badge bg-info">قيد الانتظار</span>',
    '<span class="badge bg-warning">قيد الانتظار</span><span class="badge">تم الاستلام</span>',
    '<span class="badge bg-warning">قيد الانتظار</span> تم الاستلام',
    '<span class="badge bg-warning">قيد الانتظار</span><script>ignored</script>',
    '<span class="badge bg-primary"><i class="fa fa-truck"></i> تم تسليم المورد (جاهز للاستلام)</span>',
    '<span class="badge bg-info">قيد التوصيل (في انتظار تسليم المورد)</span>',
    '<span class="badge bg-success">تم الاستلام بنجاح</span>',
  ]) {
    const c = client([order(987654, status)], "<h1>Incomplete</h1>");
    const report = await readCompletePhifOrders(c, "242");
    assert.equal(c.paths.length, 1);
    assert.equal(report.complete, false);
    assert.ok(report.orders[0].detailError);
  }
});

test("pending exception does not apply to any other order state or failed detail page", async () => {
  for (const state of ["تم القبول", "قيد التوصيل", "جاهز للاستلام", "تم الاستلام", "في الانتظار", "", "unknown"]) {
    const c = client([order(11730, "قيد الانتظار"), order(10972, state)], "<h1>Unrecognized</h1>");
    const report = await readCompletePhifOrders(c, "242");
    assert.deepEqual(c.paths, ["/show-pharmacy-order/10972"]);
    assert.equal(report.complete, false);
    assert.ok(report.orders[1].detailError);
    assert.equal(report.orders.length, 2);
  }
});

test("pending order does not change multi-batch extraction or quantity/date semantics", async () => {
  const reference = await readCompletePhifOrders(client([order(10972, "تم القبول")]), "242");
  const c = client([order(11730, "قيد الانتظار"), order(10972, "تم القبول")]);
  const mixed = await readCompletePhifOrders(c, "242");
  assert.equal(mixed.complete, true);
  assert.equal(mixed.totalOrders, 2);
  assert.deepEqual(c.paths, ["/show-pharmacy-order/10972"]);
  assert.deepEqual(mixed.orders[1], reference.orders[0]);
  assert.equal(mixed.excludedZero, reference.excludedZero);
  assert.equal(mixed.orders[1].lines.length, 9);
  assert.equal(new Set(mixed.orders[1].lines.map(line => line.id)).size, 9);
  assert.ok(mixed.orders[1].lines.every(line => line.receivedQuantity === null));
});
