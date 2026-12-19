import type { PatientStatusRow } from "./queries";

export function statusMeta(row: PatientStatusRow) {
  if (row.is_archived)
    return {
      key: "archived",
      label: "مؤرشف",
      color: "bg-slate-600 text-white dark:bg-slate-500 dark:text-white",
    };

  if (row.is_follow_up_suspended)
    return {
      key: "suspended",
      label: "متابعة معلقة",
      color: "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
    };

  if (row.remaining_days !== null && row.remaining_days < -50)
    return {
      key: "old_follow_up",
      label: "متابعة قديمة",
      color: "bg-slate-300 text-slate-700 dark:bg-slate-700 dark:text-slate-300",
    };

  if (row.review_status === "needs_review")
    return { key: "review", label: "يحتاج مراجعة", color: "bg-warning text-warning-foreground" };

  if (row.remaining_days !== null) {
    if (row.remaining_days < 0)
      return {
        key: "overdue",
        label: "متأخر",
        color: "bg-destructive text-destructive-foreground",
      };
    if (row.remaining_days <= 3)
      return { key: "due", label: "قريب الاستحقاق", color: "bg-warning text-warning-foreground" };
  }

  if (row.current_cycle_status === "Waiting")
    return {
      key: "waiting",
      label: row.phif_due_summaries?.length ? "موعد استحقاق قادم" : "بانتظار الصرف",
      color: "bg-success text-success-foreground",
    };

  return { key: "ok", label: "مكتمل", color: "bg-secondary text-secondary-foreground" };
}
