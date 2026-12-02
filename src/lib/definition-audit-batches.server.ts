import { createHash, randomUUID } from "node:crypto";
import {
  sources,
  requireDefinitionAuditAdmin,
  type AuditSource,
  type runDefinitionAudit,
} from "./definition-audit.server";
import { emptyAuditSnapshot, type AuditSnapshot } from "./definition-audit.helpers";
import { createStreamingAudit, type StreamingAuditCheckpoint } from "./definition-audit.streaming";
import {
  AuditDigest,
  openAuditCheckpoint,
  sealAuditCheckpoint,
} from "./definition-audit-checkpoint.server";
import { createAuditItemsDiagnostics } from "./definition-audit-diagnostics.server";

const PAGE_SIZE = 100;
const SUPPORT = (Object.keys(sources) as AuditSource[]).filter((s) => s !== "items");
const SEQUENCE = [...SUPPORT, "items", "items", ...SUPPORT] as AuditSource[];
type Read = { count: number; digest: string };
type Checkpoint = {
  version: number;
  expiresAt: number;
  runId: ReturnType<typeof randomUUID>;
  startedAt: string;
  sequence: number;
  offset: number;
  pageNumber: number;
  expected: number | null;
  lastId: string | null;
  hash: ReturnType<AuditDigest["save"]>;
  support: AuditSnapshot;
  audit?: StreamingAuditCheckpoint;
  before: Partial<Record<AuditSource, Read>>;
  after: Partial<Record<AuditSource, Read>>;
};
export type AuditBatchResult = {
  checkpoint: string | null;
  runId: string;
  progress: { stage: string; source: string; read: number; expected: number | null };
  report?: Awaited<ReturnType<typeof runDefinitionAudit>>;
};
const canonical = (v: any): any =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;

/** One page per HTTP request. Replay is safe: all operations are reads, state is immutable to the client. */
export async function runDefinitionAuditBatch(
  db: any,
  pharmacyId: string,
  userId: string,
  token?: string,
  signal?: AbortSignal,
): Promise<AuditBatchResult> {
  const state: Checkpoint = token
    ? openAuditCheckpoint(token, pharmacyId, userId)
    : {
        version: 1,
        expiresAt: Date.now() + 60 * 60 * 1000,
        runId: randomUUID(),
        startedAt: new Date().toISOString(),
        sequence: 0,
        offset: 0,
        pageNumber: 0,
        expected: null,
        lastId: null,
        hash: new AuditDigest().save(),
        support: emptyAuditSnapshot(),
        before: {},
        after: {},
      };
  signal?.throwIfAborted();
  const source = SEQUENCE[state.sequence];
  const stage =
    state.sequence < SUPPORT.length
      ? "support_read"
      : state.sequence === SUPPORT.length
        ? "identity_evidence"
        : state.sequence === SUPPORT.length + 1
          ? "inspect_items"
          : source
            ? "verify_sources"
            : "finalize";
  if (!source) {
    const audit = createStreamingAudit(state.support, pharmacyId);
    if (state.audit) audit.restore(state.audit);
    const result = audit.finish();
    const manifest = (Object.keys(sources) as AuditSource[]).map((source) => {
      const a = state.before[source],
        b = state.after[source];
      const stable = !!a && !!b && a.count === b.count && a.digest === b.digest;
      return {
        source,
        count: a?.count || 0,
        verificationCount: b?.count || 0,
        status: stable ? "observed_stable" : "changed",
        reason: stable ? null : "تغيرت البيانات بين الدفعات؛ أعد الفحص",
      };
    });
    const complete = manifest.every((m) => m.status === "observed_stable") && !result.orphanItems;
    const report: Awaited<ReturnType<typeof runDefinitionAudit>> = {
      runId: state.runId,
      schemaVersion: 1,
      ruleVersion: "definitions-2",
      pharmacyId,
      startedAt: state.startedAt,
      finishedAt: new Date().toISOString(),
      coverage: complete ? "observed_stable" : "incomplete",
      consistency: "unverified_snapshot",
      previousRun: null,
      evidenceFingerprint: complete
        ? createHash("sha256")
            .update(
              JSON.stringify(
                [...SUPPORT, "items" as const].map((s) => [s, state.before[s]?.digest]),
              ),
            )
            .digest("hex")
        : null,
      notice:
        "قراءة كاملة مرتين على دفعات لكشف التغيّر، وليست لقطة ذرّية. قائمة الأدلة مختصرة؛ توافق SQL المنشور غير متحقق.",
      manifest,
      counts: {
        invoices: state.before.invoices?.count || 0,
        items: state.before.items?.count || 0,
        definitions: state.support.settings.length,
        errors: complete ? result.errors : 0,
        reviews: complete ? result.reviews : 0,
        unverified:
          (complete ? result.unverified : 0) +
          1 +
          manifest.filter((m) => m.status !== "observed_stable").length +
          Number(result.orphanItems),
      },
      findingsTotal: complete ? result.findingsTotal : 0,
      findingsTruncated: complete ? result.findingsTruncated : false,
      findings: complete ? result.findings : [],
    };
    signal?.throwIfAborted();
    return {
      checkpoint: null,
      runId: state.runId,
      progress: {
        stage: "finished",
        source: "",
        read: report.counts.items,
        expected: report.counts.items,
      },
      report,
    };
  }
  const diagnostics =
    stage === "identity_evidence"
      ? createAuditItemsDiagnostics(state.runId, state.startedAt, signal)
      : undefined;
  try {
    const [table, fields] = sources[source];
    state.pageNumber++;
    diagnostics?.queryStarted(state.pageNumber, state.offset);
    const page = await db
      .from(table)
      .select(fields, state.offset === 0 ? { count: "exact" } : undefined)
      .eq(source === "items" ? "phif_invoices.pharmacy_id" : "pharmacy_id", pharmacyId)
      .order("id")
      .range(state.offset, state.offset + PAGE_SIZE - 1);
    diagnostics?.queryFinished(Array.isArray(page.data) ? page.data.length : null, !!page.error);
    signal?.throwIfAborted();
    if (page.error || !Array.isArray(page.data))
      throw new Error("تعذر تحميل الدفعة؛ يمكن استئناف آخر نقطة ناجحة");
    if (state.expected === null) {
      if (!Number.isSafeInteger(page.count) || page.count < 0)
        throw new Error("تعذر التحقق من اكتمال المصدر");
      state.expected = page.count;
    }
    const data = page.data;
    if (
      state.expected === null ||
      data.length > PAGE_SIZE ||
      state.offset + data.length > state.expected ||
      (!data.length && state.offset < state.expected)
    )
      throw new Error("تغير عدد السجلات أو نقصت الصفحات؛ ابدأ فحصًا جديدًا");
    const hash = new AuditDigest().restore(state.hash);
    for (const row of data) {
      if (typeof row.id !== "string" || (state.lastId !== null && row.id <= state.lastId))
        throw new Error("تغير ترتيب السجلات أو تكررت؛ ابدأ فحصًا جديدًا");
      if (
        (source === "items" ? row.phif_invoices?.pharmacy_id : row.pharmacy_id) !== pharmacyId ||
        (source === "links" && row.target && row.target.pharmacy_id !== pharmacyId) ||
        (source === "links" && row.source && row.source.phif_invoices?.pharmacy_id !== pharmacyId)
      )
        throw new Error("فشل التحقق من نطاق الصيدلية");
      state.lastId = row.id;
      hash.update(JSON.stringify(canonical(row)) + "\n");
    }
    diagnostics?.recordsChecked();
    if (stage === "support_read") state.support[source].push(...data);
    if (source === "items") {
      diagnostics?.evidenceStarted();
      const audit = createStreamingAudit(state.support, pharmacyId);
      if (state.audit) audit.restore(state.audit);
      if (stage === "identity_evidence") audit.addEvidence(data);
      else audit.inspectBatch(data);
      state.audit = audit.checkpoint();
      diagnostics?.evidenceFinished();
    }
    state.offset += data.length;
    state.hash = hash.save();
    const progress = { stage, source, read: state.offset, expected: state.expected };
    if (state.offset === state.expected) {
      (state.sequence <= SUPPORT.length ? state.before : state.after)[source] = {
        count: state.offset,
        digest: hash.hex(),
      };
      state.sequence++;
      state.offset = 0;
      state.pageNumber = 0;
      state.expected = null;
      state.lastId = null;
      state.hash = new AuditDigest().save();
    }
    signal?.throwIfAborted();
    return {
      checkpoint: sealAuditCheckpoint(state, pharmacyId, userId),
      runId: state.runId,
      progress,
    };
  } catch (error) {
    diagnostics?.failed(error);
    throw error;
  } finally {
    diagnostics?.dispose();
  }
}

export async function runAuthorizedAuditBatch(
  getSession: () => Promise<any>,
  db: any,
  checkpoint?: string,
  signal?: AbortSignal,
) {
  const context = await getSession();
  await requireDefinitionAuditAdmin(db, context);
  const result = await runDefinitionAuditBatch(
    db,
    context.pharmacy_id,
    context.session.data.user_id,
    checkpoint,
    signal,
  );
  const current = await getSession();
  if (
    current.pharmacy_id !== context.pharmacy_id ||
    current.session.data.user_id !== context.session.data.user_id
  )
    throw new Error("تغيرت الجلسة أثناء الفحص");
  await requireDefinitionAuditAdmin(db, current);
  return result;
}
