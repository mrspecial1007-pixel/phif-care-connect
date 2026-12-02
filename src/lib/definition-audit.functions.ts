import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { runAuthorizedDefinitionAudit } from "./definition-audit.request";
import { auditReviewExportInput } from "./definition-audit-export.model";

export const runDefinitionAuditBatchReport = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => z.object({ checkpoint: z.string().max(11184848).optional() }).strict().parse(value))
  .handler(async ({ data }) => {
    const { getRequest, setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "private, no-store");
    const { requirePharmacySession } = await import("./pharmacy-session.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { runAuthorizedAuditBatch } = await import("./definition-audit-batches.server");
    return runAuthorizedAuditBatch(requirePharmacySession, supabaseAdmin, data.checkpoint, getRequest().signal);
  });

export const exportDefinitionAuditReview = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => auditReviewExportInput.parse(value))
  .handler(async ({ data }) => {
    const { requirePharmacySession } = await import("./pharmacy-session.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { exportAuthorizedDefinitionAudit } = await import("./definition-audit-export.server");
    return exportAuthorizedDefinitionAudit(requirePharmacySession, supabaseAdmin, data);
  });

export const runDefinitionAuditReport = createServerFn({ method: "POST" })
  .inputValidator((value: unknown) => z.object({}).strict().parse(value))
  .handler(async () => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const requestSignal = getRequest().signal;
    const { requirePharmacySession } = await import("./pharmacy-session.server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { requireDefinitionAuditAdmin, runDefinitionAudit } = await import("./definition-audit.server");
    return runAuthorizedDefinitionAudit(requirePharmacySession, supabaseAdmin, requireDefinitionAuditAdmin,
      (db, pharmacyId) => runDefinitionAudit(db, pharmacyId, requestSignal));
  });
