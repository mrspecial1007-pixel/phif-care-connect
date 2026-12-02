import { appendFileSync, statSync } from "node:fs";

export const ordersLogFile = new URL("../diagnostics/orders-details.jsonl", import.meta.url);
// Temporary investigation only. Never retain response bodies or arbitrary errors.
const expiresAt = Date.parse("2026-11-27T00:00:00Z");
export function writeOrdersFileLog(event, target = ordersLogFile) {
  try {
    if (process.env.NODE_TEST_CONTEXT && target === ordersLogFile) return;
    if (Date.now() >= expiresAt) return;
    try { if (statSync(target).size >= 5 * 1024 * 1024) return; }
    catch (error) { if (error.code !== "ENOENT") return; }
    appendFileSync(target, JSON.stringify(event) + "\n", { encoding: "utf8", mode: 0o600 });
  } catch { /* Logging must never change synchronization results. */ }
}

export function safeOrdersUrl(value) {
  try {
    const url = new URL(value, "https://his.phif.gov.ly");
    if (url.origin !== "https://his.phif.gov.ly" || url.username || url.password) return null;
    return /^\/(?:show-pharmacy-order\/\d+|login|home)$/.test(url.pathname)
      ? url.origin + url.pathname : null;
  } catch { return null; }
}

export function safeOrdersFrames(error) {
  // Extract source coordinates only, never the message, arguments or full paths.
  return String(error?.stack || "").split("\n").slice(1, 12).flatMap(line => {
    const match = /\/(orders|client|http2Transport)\.js:(\d+):(\d+)\)?$/.exec(line.replace(/\\/g, "/"));
    return match ? [`${match[1]}.js:${match[2]}:${match[3]}`] : [];
  });
}
