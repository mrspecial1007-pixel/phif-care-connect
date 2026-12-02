import type { AuditBatchResult } from "./definition-audit-batches.server";

/** Manual orchestration only; importing this module never starts a request. */
export async function continueAuditBatches(
  run: (options: {
    data: { checkpoint?: string };
    signal: AbortSignal;
  }) => Promise<AuditBatchResult>,
  state: { checkpoint?: string },
  signal: AbortSignal,
  progress: (value: AuditBatchResult["progress"]) => void,
) {
  for (;;) {
    signal.throwIfAborted();
    const result = await run({ data: { checkpoint: state.checkpoint }, signal });
    signal.throwIfAborted();
    if (result.report) {
      state.checkpoint = undefined;
      return result.report;
    }
    if (!result.checkpoint || result.checkpoint === state.checkpoint)
      throw new Error("لم تتقدم دفعة التدقيق");
    state.checkpoint = result.checkpoint;
    progress(result.progress);
  }
}
