import test from "node:test";
import assert from "node:assert/strict";
import { parsePhifOrderDetails } from "../phif/orders.js";
import { order10972Html } from "./fixtures/order-10972.js";

// Regression variant of the earlier sanitized fixture, based on the user's
// described hidden-input layout; not a capture of the latest upstream response.
const hiddenHtml = order10972Html.replaceAll('name="supplier_qunttity[]"', 'type="hidden"');

test("hidden qun inputs preserve all batch identities, amounts, stages and dates", () => {
  const old = parsePhifOrderDetails(order10972Html);
  const result = parsePhifOrderDetails(hiddenHtml);
  assert.deepEqual(result, old);
  assert.equal(result.length, 17);
  assert.equal(new Set(result.map(line => line.id)).size, 17);
  assert.equal(result.filter(line => line.medicine.startsWith("SITAGLIMET")).length, 7);
  assert.ok(result.every(line => line.receivedQuantity === null));
  assert.equal(result[4].requestedQuantity, 30);
  assert.equal(result[4].supplierQuantity, 0);
});

test("missing, conflicting and duplicate identity/quantity fields still fail closed", () => {
  for (const html of [
    hiddenHtml.replace('id="action_container_66256"', 'id="action_container_999"'),
    hiddenHtml.replace('id="action_container_66256"', ''),
    hiddenHtml.replace('id="status_container_66256"', 'id="status_container_999"'),
    hiddenHtml.replace('id="qun_66256"', 'id="qun_999"'),
    hiddenHtml.replace('id="qun_66256"', ''),
    hiddenHtml.replace('id="qun_66256">', 'id="qun_66256"><input name="supplier_qunttity[]" value="999">'),
    hiddenHtml + hiddenHtml,
  ]) assert.throws(() => parsePhifOrderDetails(html));
});
