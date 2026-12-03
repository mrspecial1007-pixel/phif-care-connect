import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, RefreshCw, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PhifPreparationList } from "@/components/PhifPreparationList";
import { PatientProfileLink } from "@/components/DashboardNavigation";
import { usePatientStatuses, useSession } from "@/lib/queries";
import { getItemsAnalytics } from "@/lib/items-analytics.functions";
import { currentReportMonth, financialSummary } from "@/lib/items-analytics.helpers";
import { itemsAnalyticsScope, itemsAnalyticsCacheOptions } from "@/lib/items-analytics-cache.helpers";
import { aggregatePhifAnalytics, analyticsBoxLabel } from "@/lib/phif-analytics.model";
import { analyticsMonths } from "@/lib/phif-analytics-period.helpers";
import { buildPhifPreparationIndex } from "@/lib/phif-preparation.helpers";
import { groupPreparationItems } from "@/lib/phif-preparation-list.helpers";
import { todayISOLocal } from "@/lib/date";
import { cockpitPatientLists, cockpitSyncStopped } from "@/lib/cockpit.helpers";
import { getCockpitSync } from "@/lib/cockpit.functions";

const fmt = (n: number, d = 0) => n.toLocaleString("en-US", { maximumFractionDigits: d });
const money = (n: number | null | undefined) => n == null ? "لا توجد بيانات" : `${fmt(n, 3)} دينار`;
const monthLabel = (month: string) => new Intl.DateTimeFormat("ar-LY-u-nu-latn", { month: "long", year: "numeric" }).format(new Date(`${month}-15T12:00:00`));
const dateLabel = (date: string | null | undefined) => date ? new Intl.DateTimeFormat("ar-LY-u-nu-latn", { dateStyle: "medium", timeStyle: "short" }).format(new Date(date)) : "لا توجد بيانات";
const Empty = ({ children = "لا توجد بيانات" }: { children?: ReactNode }) => <p className="py-5 text-center text-xs leading-6 text-muted-foreground">{children}</p>;

function Panel({ n, title, loading, error, children }: { n: number; title: string; loading: boolean; error?: boolean; children: ReactNode }) {
  return <section className="flex min-w-0 flex-col rounded-lg border border-border bg-card p-3">
    <header className="mb-3 flex items-start justify-between gap-2">
      <div className="flex min-w-0 items-start gap-2"><span className="pt-0.5 font-mono text-xs text-primary">{String(n).padStart(2, "0")}</span><h2 className="text-sm font-semibold leading-5">{title}</h2></div>
      <span className="flex shrink-0 items-center gap-1 pt-1 text-[10px] text-muted-foreground"><span className={`size-1.5 rounded-full ${loading ? "bg-chart-4 motion-safe:animate-pulse" : error ? "bg-destructive" : "bg-success"}`} />{loading ? "جاري التحميل" : error ? "غير متاح" : "جاهز"}</span>
    </header>
    {loading ? <div className="min-h-28 rounded-md bg-muted motion-safe:animate-pulse" /> : error ? <Empty>تعذر تحميل البيانات؛ أعد المحاولة.</Empty> : children}
  </section>;
}

function PatientList({ rows }: { rows: ReturnType<typeof cockpitPatientLists>["due"] }) {
  return <><div className="mb-2 font-mono text-3xl font-bold tabular-nums">{fmt(rows.length)}</div>
    {rows.length ? <ul className="max-h-64 divide-y divide-border overflow-y-auto pe-1">
      {rows.map(p => <li key={p.patient_id} className="space-y-1.5 py-2 text-xs">
        <div className="flex items-start justify-between gap-2"><PatientProfileLink patientId={p.patient_id} className="min-w-0 break-words font-medium hover:text-primary">{p.patient_name}</PatientProfileLink><bdi className="shrink-0 font-mono text-muted-foreground">{p.displayDue}</bdi></div>
        {p.phone ? <a href={`tel:${p.phone}`} className="inline-flex items-center gap-1.5 text-primary"><Phone className="size-3" /><bdi dir="ltr">{p.phone}</bdi></a> : <span className="text-muted-foreground">الهاتف غير مسجل</span>}
      </li>)}
    </ul> : <Empty />}
  </>;
}

export function CockpitDashboard() {
  const session = useSession();
  const scope = itemsAnalyticsScope(session.data);
  const patients = usePatientStatuses();
  const currentMonth = currentReportMonth();
  const [month, setMonth] = useState(currentMonth);
  const [monthPicker, setMonthPicker] = useState(false);
  const today = todayISOLocal();
  const until = useMemo(() => {
    const date = new Date(`${today}T12:00:00`); date.setDate(date.getDate() + 3);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }, [today]);
  const reportOptions = (selectedMonth: string) => ({ ...itemsAnalyticsCacheOptions,
    queryKey: ["items_analytics", scope, "cockpit", selectedMonth], enabled: !!scope,
    queryFn: () => getItemsAnalytics({ data: { month: selectedMonth, source: "all", financial: false } }),
  });
  const topReport = useQuery(reportOptions(month));
  const currentReport = useQuery(reportOptions(currentMonth));
  const sync = useQuery({ queryKey: ["items_analytics", scope, "cockpit_sync"], enabled: !!scope,
    queryFn: () => getCockpitSync(), staleTime: 30_000, refetchInterval: 60_000, retry: false });
  const lists = useMemo(() => cockpitPatientLists(patients.data || [], today, until), [patients.data, today, until]);
  const preparation = useMemo(() => buildPhifPreparationIndex(patients.data || [], today, until), [patients.data, today, until]);
  const preparationReport = useMemo(() => groupPreparationItems(patients.data || [], preparation), [patients.data, preparation]);
  const aggregate = useMemo(() => topReport.data && !topReport.error ? aggregatePhifAnalytics(topReport.data.movements) : null, [topReport.data, topReport.error]);
  const finances = useMemo(() => currentReport.data && !currentReport.error && currentReport.data.movements.length
    ? financialSummary(currentReport.data.movements) : null, [currentReport.data, currentReport.error]);
  const stopped = cockpitSyncStopped(sync.data?.lastSuccess ?? null);
  const patientError = !!patients.error;
  const refresh = () => { void patients.refetch(); void topReport.refetch(); void currentReport.refetch(); void sync.refetch(); };

  return <div className="dark" dir="rtl"><div className="space-y-3 rounded-lg bg-background p-3 text-foreground sm:p-4">
    <div className="flex items-center justify-between gap-2"><div><h1 className="text-lg font-bold">لوحة القيادة</h1><p className="mt-1 text-[11px] text-muted-foreground">{monthLabel(currentMonth)}</p></div><Button variant="outline" size="icon" onClick={refresh} title="تحديث البيانات المحفوظة" aria-label="تحديث البيانات المحفوظة"><RefreshCw className="size-4" /></Button></div>
    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
      <Panel n={1} title="المستفيدون المستحقون اليوم وخلال 3 أيام" loading={patients.isLoading} error={patientError}><PatientList rows={lists.due} /></Panel>
      <Panel n={2} title="المستفيدون المتأخرون عن موعدهم" loading={patients.isLoading} error={patientError}><PatientList rows={lists.overdue} /></Panel>
      <Panel n={3} title="أكثر 10 أصناف صرفًا بالعلب" loading={topReport.isLoading} error={!!topReport.error}>
        <div className="mb-2 flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">{monthLabel(month)}</span><Button size="icon" variant="ghost" aria-label="تبديل شهر أعلى الأصناف" title="تبديل الشهر" onClick={() => setMonthPicker(v => !v)}><CalendarDays className="size-4" /></Button></div>
        {monthPicker && <Input type="month" aria-label="شهر أعلى الأصناف" value={month} max={currentMonth} className="mb-3" onChange={e => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value)) setMonth(e.target.value); }} />}
        {!aggregate?.rows ? <Empty /> : !aggregate.rankingComplete ? <Empty>الترتيب غير متاح: {analyticsBoxLabel(aggregate.total)} أو هويات علمية غير محسومة.</Empty> : <ol className="divide-y divide-border">
          {aggregate.generics.filter(g => g.identityComplete && g.total.value !== null).slice(0, 10).map((g, i) => <li key={g.id} className="flex items-start gap-2 py-2 text-xs"><span className="w-4 shrink-0 font-mono text-muted-foreground">{i + 1}</span><div className="min-w-0 flex-1"><p className="break-words font-medium"><bdi>{g.name}</bdi></p><p className="mt-1 flex flex-wrap gap-1 text-[10px] text-muted-foreground"><bdi>{g.strength}</bdi><bdi>{g.form}</bdi></p></div><span className="shrink-0 text-primary"><bdi>{fmt(g.total.value!, 3)}</bdi> علبة</span></li>)}
        </ol>}
      </Panel>
      <Panel n={4} title="مخزون PHIF Supplier مقابل المخزون الفعلي" loading={false}>
        <div className="mb-2 flex flex-wrap gap-3 text-[10px]"><span className="flex items-center gap-1"><i className="size-2 rounded-sm bg-chart-2" />PHIF Supplier</span><span className="flex items-center gap-1"><i className="size-2 rounded-sm bg-chart-1" />المخزون الفعلي</span></div>
        <Empty>لا توجد بيانات مخزون شهرية موثقة تفصل المصدرين؛ كميات الصرف ليست أرصدة مخزون.</Empty>
        <div className="grid grid-cols-2 gap-2 text-[10px] sm:grid-cols-3">{analyticsMonths(currentMonth).map(m => <div key={m} className="border-t border-border pt-2"><p className="font-medium">{monthLabel(m)}</p><p className="mt-1 text-muted-foreground">Supplier / Actual: غير متاح</p><p className="text-muted-foreground">الفرق بالعلب: لا توجد بيانات</p></div>)}</div>
      </Panel>
      <Panel n={5} title="إجمالي الصرف والتكلفة هذا الشهر" loading={currentReport.isLoading} error={!!currentReport.error}>
        <div className="space-y-4"><div><p className="mb-1 text-xs text-muted-foreground">قيمة الصرف</p><p className="break-words text-2xl font-bold tabular-nums">{money(finances?.revenue)}</p></div><div className="border-t border-border pt-3"><p className="mb-1 text-xs text-muted-foreground">التكلفة</p><p className="break-words text-lg font-semibold text-primary tabular-nums">{money(finances?.cost)}</p></div></div>
        {finances && (finances.cost == null || finances.revenue == null) && <p className="mt-3 text-[11px] leading-5 text-muted-foreground">الإجمالي غير متاح عند نقص البيانات أو عدم توفر صلاحية عرضها.</p>}
        {finances?.cost != null && <p className="mt-3 text-[10px] leading-5 text-muted-foreground">{currentReport.data?.notes.actual}</p>}
      </Panel>
      <Panel n={6} title="حالة المزامنة" loading={sync.isLoading} error={!!sync.error}>
        <div className="flex items-start gap-2"><span className={`mt-1 size-3 shrink-0 rounded-full ${stopped === true ? "bg-destructive" : stopped === false ? "bg-success" : "bg-muted"}`} /><div className="min-w-0"><p className={`text-sm font-semibold ${stopped === true ? "text-destructive" : "text-foreground"}`}>{stopped === true ? "تنبيه: المزامنة متوقفة منذ 24 ساعة أو أكثر" : stopped === false ? "آخر مزامنة ناجحة" : "لا توجد بيانات"}</p><p className="mt-2 text-xs leading-6 text-muted-foreground">{dateLabel(sync.data?.lastSuccess)}</p></div></div>
        <div className="mt-3 space-y-1 border-t border-border pt-2 text-[10px] leading-5 text-muted-foreground"><p>الفواتير: {dateLabel(sync.data?.invoices)}</p><p>المخزون: {dateLabel(sync.data?.stock)}</p></div>
      </Panel>
      <Panel n={7} title="أدوية التجهيز" loading={patients.isLoading} error={patientError}>
        <div className="flex items-center justify-between gap-2"><div><p className="font-mono text-3xl font-bold text-primary">{fmt(preparationReport.groups.length)}</p><p className="mt-1 text-xs text-muted-foreground">أصناف مطلوبة اليوم وخلال 3 أيام</p></div><ChevronLeft className="size-5 text-muted-foreground" /></div>
        <div className="mt-3 border-t border-border pt-3"><PhifPreparationList rows={patients.data || []} preparation={preparation} from={today} to={until} /></div>
      </Panel>
    </div>
  </div></div>;
}
