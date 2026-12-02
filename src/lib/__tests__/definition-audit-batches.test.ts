import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  AuditDigest,
  openAuditCheckpoint,
  sealAuditCheckpoint,
} from "../definition-audit-checkpoint.server";
import {
  runDefinitionAuditBatch,
  runAuthorizedAuditBatch,
  type AuditBatchResult,
} from "../definition-audit-batches.server";
import { runDefinitionAudit, sources } from "../definition-audit.server";
import { continueAuditBatches } from "../definition-audit-batches.runner";
import { emptyAuditSnapshot } from "../definition-audit.helpers";
import { scientificReportIdentity } from "../report-medication-evidence.helpers";
import { actualItemSignature, actualLinkIdentity } from "../actual-stock-links.helpers";

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "local-test-secret-not-for-production");
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fixture() {
  const raw = emptyAuditSnapshot();
  raw.invoices = ["10", "11"].map((month) => ({
    id: `v${month}`,
    pharmacy_id: "own",
    invoice_number: month,
    dispensing_date: `2026-${month}-01`,
  }));
  raw.items = Array.from({ length: 215 }, (_, n) => ({
    id: String(n).padStart(6, "0"),
    phif_invoice_id: `v${n % 2 ? "10" : "11"}`,
    phif_invoices: { pharmacy_id: "own" },
    active_ingredient: n % 2 ? "INSULIN(HUMAN)" : "INSULIN (HUMAN)",
    strength: n % 5 ? "100IU" : "200IU",
    source_classification: n % 3 ? "phif-supplier" : "actual-supplier",
    brand: `Brand ${n % 4}`,
    quantity: n % 7 ? 30 : null,
    metadata:
      n % 6
        ? {
            dosage_form: n % 9 ? "pen" : "vial",
            quantity_unit: "pen",
            package_quantity: n % 2 ? 28 : 30,
          }
        : {},
  }));
  raw.items[214] = { ...raw.items[214], active_ingredient: "SAVED", metadata: {} };
  raw.settings = [
    {
      id: "s",
      pharmacy_id: "own",
      item_identity: scientificReportIdentity({
        ...raw.items[214],
        metadata: { dosage_form: "tablet" },
      }).key,
      base_unit: "tablet",
      units_per_box: 30,
      supplier_quantity_unit: "TAB",
      supplier_unit_exceptions: { v10: "TAB" },
    },
  ];
  const source = raw.items[0];
  const target = {
    id: "stock",
    pharmacy_id: "own",
    source_stock_id: "stock",
    brand_name: source.brand,
    active_ingredient: source.active_ingredient,
    strength: source.strength,
    dosage_unit: "pen",
    package_quantity: 1,
    is_current: true,
  };
  raw.stocks = [target];
  raw.links = [
    {
      id: "link",
      pharmacy_id: "own",
      phif_invoice_item_id: source.id,
      source,
      target,
      is_active: true,
      source_signature: actualItemSignature(source),
      source_identity: actualLinkIdentity(source, target),
    },
  ];
  raw.decisions = [{ id: "d", pharmacy_id: "own", phif_invoice_item_id: "deleted" }];
  return raw;
}

function database(raw = fixture()) {
  const data = Object.fromEntries(
    Object.entries(sources).map(([key, [table]]) => [table, raw[key as keyof typeof raw]]),
  );
  const calls: { table: string; from: number; to: number; count: boolean }[] = [];
  let broken = false,
    enabled = true;
  const db = {
    from(table: string) {
      let count = false;
      const filters: Record<string, unknown> = {};
      const q: any = {
        select: (_: unknown, options: any) => {
          count = options?.count === "exact";
          return q;
        },
        eq: (k: string, v: unknown) => {
          filters[k] = v;
          return q;
        },
        order: () => q,
        maybeSingle: async () => ({
          data:
            enabled && filters.pharmacy_id === "own" && filters.id === "admin"
              ? { id: "admin" }
              : null,
        }),
        range: async (from: number, to: number) => {
          calls.push({ table, from, to, count });
          expect(
            filters[table === "phif_invoice_items" ? "phif_invoices.pharmacy_id" : "pharmacy_id"],
          ).toBe("own");
          if (broken) throw new Error("network");
          const rows = data[table];
          return { data: rows.slice(from, to + 1), count: count ? rows.length : null };
        },
      };
      return q;
    },
  };
  return {
    db,
    calls,
    raw,
    fail: (value: boolean) => {
      broken = value;
    },
    enable: (value: boolean) => {
      enabled = value;
    },
  };
}
async function finish(db: any, checkpoint?: string) {
  let reply: AuditBatchResult;
  do {
    reply = await runDefinitionAuditBatch(db, "own", "admin", checkpoint);
    checkpoint = reply.checkpoint || undefined;
  } while (!reply.report);
  return reply.report;
}

describe("stateless independent audit requests", () => {
  it("preserves native SHA256 across arbitrary UTF-8 chunk boundaries", () => {
    const text = "عربي 💊 identity\n".repeat(137);
    let hash = new AuditDigest();
    const bytes = Buffer.from(text);
    for (let i = 0; i < bytes.length; i += 37) {
      hash.update(bytes.subarray(i, i + 37));
      hash = new AuditDigest().restore(JSON.parse(JSON.stringify(hash.save())));
    }
    expect(hash.hex()).toBe(createHash("sha256").update(text).digest("hex"));
  });
  it("encrypts state, rejects tampering, expiration, different pharmacy/user and secret rotation", () => {
    const value = { version: 1, expiresAt: Date.now() + 60000, private: "NEVER_PLAINTEXT" };
    const token = sealAuditCheckpoint(value, "own", "admin");
    expect(token).not.toContain("NEVER_PLAINTEXT");
    expect(openAuditCheckpoint(token, "own", "admin")).toEqual(value);
    for (const [p, u] of [
      ["other", "admin"],
      ["own", "employee"],
    ])
      expect(() => openAuditCheckpoint(token, p, u)).toThrow();
    const b = Buffer.from(token, "base64url");
    b[30] ^= 1;
    expect(() => openAuditCheckpoint(b.toString("base64url"), "own", "admin")).toThrow();
    expect(() =>
      openAuditCheckpoint(
        sealAuditCheckpoint({ ...value, expiresAt: 0 }, "own", "admin"),
        "own",
        "admin",
      ),
    ).toThrow();
    vi.stubEnv("SESSION_SECRET", "rotated");
    expect(() => openAuditCheckpoint(token, "own", "admin")).toThrow();
  });
  it("matches the previous complete report and export fingerprint with fresh instances between requests", async () => {
    const old = database(),
      current = database(),
      before = structuredClone(current.raw);
    const expected = await runDefinitionAudit(old.db, "own"),
      actual = await finish(current.db);
    expect(actual.coverage).toBe("observed_stable");
    for (const key of [
      "counts",
      "findings",
      "findingsTotal",
      "findingsTruncated",
      "manifest",
      "evidenceFingerprint",
    ] as const)
      expect(actual[key], key).toEqual(expected[key]);
    expect(current.raw).toEqual(before);
    expect(current.calls.filter((c) => c.count)).toHaveLength(14);
    expect(current.calls.every((c) => c.to - c.from === 99)).toBe(true);
    expect(current.calls.length).toBeGreaterThan(14);
  });
  it("performs only one read per request; failed page can resume, replay and restart without a stuck lock", async () => {
    const d = database();
    const first = await runDefinitionAuditBatch(d.db, "own", "admin");
    expect(d.calls).toHaveLength(1);
    expect(first.report).toBeUndefined();
    d.fail(true);
    await expect(finish(d.db, first.checkpoint!)).rejects.toThrow("network");
    d.fail(false);
    const a = await finish(d.db, first.checkpoint!),
      b = await finish(d.db, first.checkpoint!);
    expect(a.evidenceFingerprint).toBe(b.evidenceFingerprint);
    expect(a.counts).toEqual(b.counts);
    expect((await finish(d.db)).coverage).toBe("observed_stable");
  });
  it("does not certify changes between passes or silently accept missing pages", async () => {
    const d = database();
    let reply: AuditBatchResult;
    let token: string | undefined;
    do {
      reply = await runDefinitionAuditBatch(d.db, "own", "admin", token);
      token = reply.checkpoint!;
    } while (reply.progress.stage !== "identity_evidence" || reply.progress.read < 215);
    d.raw.items[0].quantity = 999;
    const changed = await finish(d.db, token);
    expect(changed.coverage).toBe("incomplete");
    expect(changed.findings).toEqual([]);
    const second = database();
    let r: AuditBatchResult;
    token = undefined;
    do {
      r = await runDefinitionAuditBatch(second.db, "own", "admin", token);
      token = r.checkpoint!;
    } while (r.progress.stage !== "identity_evidence");
    second.raw.items.splice(100);
    await expect(finish(second.db, token)).rejects.toThrow("الصفحات");
  });
  it("rejects non-admin, disabled admin, cross-pharmacy checkpoints and changed sessions before returning state", async () => {
    const d = database();
    const context = {
      pharmacy_id: "own",
      session: { data: { user_id: "admin", user_role: "admin" } },
    };
    for (const role of ["employee", null]) {
      await expect(
        runAuthorizedAuditBatch(
          async () => ({ ...context, session: { data: { user_id: "admin", user_role: role } } }),
          d.db,
        ),
      ).rejects.toThrow();
    }
    expect(d.calls).toHaveLength(0);
    d.enable(false);
    await expect(runAuthorizedAuditBatch(async () => context, d.db)).rejects.toThrow();
    d.enable(true);
    const result = await runAuthorizedAuditBatch(async () => context, d.db);
    await expect(
      runDefinitionAuditBatch(d.db, "other", "admin", result.checkpoint!),
    ).rejects.toThrow();
    let n = 0;
    await expect(
      runAuthorizedAuditBatch(
        async () => (++n === 1 ? context : { ...context, pharmacy_id: "other" }),
        d.db,
        result.checkpoint!,
      ),
    ).rejects.toThrow("تغيرت");
  });
  it("cancels before reading and retains the last acknowledged client checkpoint for explicit resume", async () => {
    const d = database(),
      c = new AbortController();
    c.abort();
    await expect(
      runDefinitionAuditBatch(d.db, "own", "admin", undefined, c.signal),
    ).rejects.toThrow();
    expect(d.calls).toHaveLength(0);
    const state: { checkpoint?: string } = {};
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        checkpoint: "good",
        progress: { stage: "identity_evidence", read: 100 },
      })
      .mockRejectedValueOnce(new Error("disconnect"));
    await expect(
      continueAuditBatches(run, state, new AbortController().signal, () => {}),
    ).rejects.toThrow("disconnect");
    expect(state.checkpoint).toBe("good");
    const report = { coverage: "observed_stable" };
    run.mockResolvedValueOnce({ report, checkpoint: null });
    expect(await continueAuditBatches(run, state, new AbortController().signal, () => {})).toBe(
      report,
    );
    expect(run.mock.calls[2][0].data.checkpoint).toBe("good");
    expect(state.checkpoint).toBeUndefined();
  });
});
