import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeOrdersUrl, safeOrdersFrames, writeOrdersFileLog } from "../phif/ordersFileLog.js";

test("diagnostics strip credentials, query strings, unknown URLs and stack messages", () => {
  assert.equal(safeOrdersUrl("https://his.phif.gov.ly/login?token=SECRET#SECRET"), "https://his.phif.gov.ly/login");
  assert.equal(safeOrdersUrl("https://SECRET:SECRET@his.phif.gov.ly/login"), null);
  assert.equal(safeOrdersUrl("https://evil.test/login"), null);
  assert.equal(safeOrdersUrl("/account/SECRET"), null);
  assert.deepEqual(safeOrdersFrames({ stack: "Error: SECRET\n at f (file:///private/orders.js:10:2)\n SECRET" }), ["orders.js:10:2"]);
});
test("file sink persists JSON and a failed sink does not throw", () => {
  const dir = mkdtempSync(join(tmpdir(), "orders-log-"));
  try {
    const path = join(dir, "log.jsonl"), entry = { orderId: "10972", stage: "fetch", event: "started" };
    writeOrdersFileLog(entry, path);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), entry);
    assert.doesNotThrow(() => writeOrdersFileLog(entry, join(dir, "absent", "log")));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
