import { createFileRoute, useLocation } from "@tanstack/react-router";
import { Gate } from "@/components/AppShell";
import { usePatientStatuses, useSession } from "@/lib/queries";
import { useDashboardPatientStats, usePatientStatusPages } from "@/lib/patient-list.queries";
import { selectDashboardPatients } from "@/lib/patient-list.helpers";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useEffect, useMemo } from "react";
import { Search, AlertTriangle, Clock, CheckCircle2, Users, Share2, Phone, PhoneOff, Star, CalendarDays, CalendarRange } from "lucide-react";
import { PatientCard } from "@/components/PatientCard";
import { buildPhifPreparationIndex, validPreparationRange } from "@/lib/phif-preparation.helpers";
import { PhifPreparationList } from "@/components/PhifPreparationList";
import { DashboardVisitProvider, useDashboardVisit } from "@/components/DashboardNavigation";
import { dashboardScope } from "@/lib/dashboard-navigation.helpers";

export const Route = createFileRoute("/")({
  component: () => <Gate><DashboardPage /></Gate>,
  head: () => ({ meta: [{ title: "المستفيدون — PHIF Tracker" }, { name: "description", content: "متابعة المستفيدين ومواعيد صرف الأدوية" }, { property: "og:title", content: "المستفيدون — PHIF Tracker" }, { property: "og:description", content: "متابعة المستفيدين ومواعيد صرف الأدوية" }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
});

export function DashboardPage() {
  const { data: session } = useSession();
  const state = useLocation({ select: location => location.state }) as any;
  const entry = state.__TSR_key || state.key || "initial", scope = dashboardScope(session);
  return <DashboardVisitProvider key={`${scope}:${entry}`} scope={scope} entry={entry} index={state.__TSR_index ?? 0}><Dashboard /></DashboardVisitProvider>;
}

function Dashboard() {
  const statsQuery = useDashboardPatientStats();
  const stats = statsQuery.data;
  const { data: session } = useSession();
  const isTiryaq = session?.pharmacy?.name === "صيدلية الترياق الشافي";
  const { view, update, recordListPosition, restoreWindow } = useDashboardVisit();
  const { q, filter, preparationMode, preparationFrom, preparationTo } = view;
  const prepared = usePatientStatuses(filter === "preparation");
  const pages = usePatientStatusPages("dashboard", q, filter, filter !== "preparation");
  const rows = filter === "preparation" ? prepared.data : pages.data?.pages.flatMap(page => page.rows);
  const isLoading = filter === "preparation" ? prepared.isLoading : pages.isLoading;
  const error = filter === "preparation" ? prepared.error : pages.error;
  const refetch = filter === "preparation" ? prepared.refetch : pages.refetch;
  useEffect(() => { if (!isLoading) restoreWindow(); }, [isLoading, restoreWindow]);
  const preparationEnd = preparationMode === "single" ? preparationFrom : preparationTo;
  const preparationValid = validPreparationRange(preparationFrom, preparationEnd);
  const preparation = useMemo(() => buildPhifPreparationIndex(rows ?? [], preparationFrom, preparationEnd), [rows, preparationFrom, preparationEnd]);

  const filtered = useMemo(() => filter === "preparation"
    ? selectDashboardPatients(rows ?? [], q, filter, isTiryaq, preparationFrom, preparationEnd)
    : rows ?? [], [rows, q, filter, isTiryaq, preparationFrom, preparationEnd]);

  const chips = [
    { k: "active", label: "نشط" },
    { k: "all", label: "الكل" },
    { k: "preparation", label: "تجهيز" },
    { k: "overdue", label: "متأخر" },
    { k: "old_follow_up", label: "متابعة قديمة" },
    { k: "suspended", label: "معلقة" },
    { k: "favorite", label: "المفضلة" },
    { k: "partial", label: "جزئي" },
    { k: "review", label: "مراجعة" },
    { k: "shared", label: "مشترك" },
    { k: "has_phone", label: "لديه هاتف" },
    { k: "no_phone", label: "بدون هاتف" },
  ] as const;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">لوحة التحكم</h1>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="إجمالي المستفيدين" value={stats?.total} icon={Users} />
        <StatCard label="مشترك بين صيدليات" value={stats?.shared} icon={Share2} tone="info" />
        <StatCard label="متأخر" value={stats?.overdue} icon={AlertTriangle} tone="destructive" />
        <StatCard label="قريب الاستحقاق" value={stats?.due} icon={Clock} tone="warning" />
        <StatCard label="صرف جزئي" value={stats?.partial} icon={CheckCircle2} tone="info" />
        <StatCard label="يحتاج مراجعة" value={stats?.review} icon={AlertTriangle} tone="warning" />
        <StatCard label="لديه رقم هاتف" value={stats?.withPhone} icon={Phone} tone="info" />
        <StatCard label="بدون رقم هاتف" value={stats?.noPhone} icon={PhoneOff} tone="warning" />
      </div>

      <div className="relative">
        <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
        <Input
          value={q}
          onChange={(e) => update(v => ({ ...v, q: e.target.value }))}
          placeholder="ابحث بالاسم أو رقم البطاقة أو رقم الهاتف..."
          className="pr-10 h-12 text-base"
        />
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1">
        {chips.filter((c) => c.k !== "preparation" || isTiryaq).map((c) => (
          <button
            key={c.k}
            type="button"
            aria-pressed={filter === c.k}
            onClick={() => update(v => ({ ...v, filter: c.k }))}
            className={`whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-medium border flex items-center gap-1 ${
              filter === c.k ? "bg-primary text-primary-foreground border-primary" : "bg-card text-muted-foreground"
            }`}
          >
            {c.k === "favorite" && <Star className={`h-3 w-3 ${filter === "favorite" ? "fill-current" : ""}`} />}
            {c.label}
          </button>
        ))}
      </div>

      {filter === "preparation" && isTiryaq && (
        <section aria-label="فترة التجهيز" className="min-w-0 space-y-3 border-y py-3">
          <ToggleGroup type="single" value={preparationMode} onValueChange={(value) => {
            if (value !== "single" && value !== "range") return;
            update(v => ({ ...v, preparationMode: value,
              preparationTo: value === "range" && v.preparationTo < v.preparationFrom ? v.preparationFrom : v.preparationTo }));
          }} variant="outline" size="sm" className="grid max-w-sm grid-cols-2" aria-label="اختيار يوم أو نطاق تواريخ">
            <ToggleGroupItem value="single"><CalendarDays className="ml-1 h-4 w-4" />يوم واحد</ToggleGroupItem>
            <ToggleGroupItem value="range"><CalendarRange className="ml-1 h-4 w-4" />من - إلى</ToggleGroupItem>
          </ToggleGroup>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="preparation-from">{preparationMode === "single" ? "تاريخ الاستحقاق" : "من تاريخ"}</Label>
              <Input id="preparation-from" type="date" value={preparationFrom} onChange={(event) => update(v => ({ ...v, preparationFrom: event.target.value }))} className="min-w-0 max-w-full" aria-invalid={!preparationValid} />
            </div>
            {preparationMode === "range" && <div className="min-w-0 space-y-1">
              <Label htmlFor="preparation-to">إلى تاريخ</Label>
              <Input id="preparation-to" type="date" value={preparationTo} min={preparationFrom || undefined} onChange={(event) => update(v => ({ ...v, preparationTo: event.target.value }))} className="min-w-0 max-w-full" aria-invalid={!preparationValid} />
            </div>}
          </div>
          {!preparationValid ? <p role="alert" className="text-sm text-destructive">اختر تاريخًا صحيحًا، على أن تكون نهاية الفترة مساوية لبدايتها أو بعدها.</p> :
            !isLoading && !error && <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{filtered.length} مستفيد ·</span>
              <PhifPreparationList rows={filtered} identityEvidence={rows} preparation={preparation} from={preparationFrom} to={preparationEnd}
                state={view.preparationList} onStateChange={change => update(v => ({ ...v, preparationList: change(v.preparationList) }))}
                onPositionChange={recordListPosition} />
            </div>}
        </section>
      )}

      {statsQuery.isError && <p role="alert" className="text-sm text-destructive">تعذر تحديث الإحصائيات. <button onClick={() => void statsQuery.refetch()}>إعادة المحاولة</button></p>}
      {error && rows?.length ? <p role="alert" className="text-sm text-destructive">تعذر التحديث؛ تظهر آخر بيانات محفوظة. <button onClick={() => void refetch()}>إعادة المحاولة</button></p> : null}
      {error && !rows?.length ? (
        <div role="alert" className="space-y-3 py-10 text-center text-destructive">
          <p>تعذر تحميل المستفيدين. تحقق من الاتصال وحاول مجددًا.</p>
          <Button onClick={() => refetch()}>إعادة المحاولة</Button>
        </div>
      ) : isLoading ? (
        <div className="text-center py-10 text-muted-foreground">جاري التحميل…</div>
      ) : filter === "preparation" && !preparationValid ? null : (
        <div className="grid gap-2">
          {filtered.map((r) => (
            <PatientCard key={r.patient_id} row={r} preparation={filter === "preparation" ? preparation.get(r.patient_id) : undefined} />
          ))}
          {filter !== "preparation" && pages.hasNextPage && <Button variant="outline" disabled={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>عرض المزيد</Button>}
          {filtered.length === 0 && (
            <div className="text-center py-10 text-muted-foreground">لا توجد نتائج</div>
          )}
        </div>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  tone = "default",
}: {
  label: string;
  value: number | undefined;
  icon: any;
  tone?: "default" | "destructive" | "warning" | "info";
}) {
  const toneCls =
    tone === "destructive"
      ? "bg-destructive/10 text-destructive"
      : tone === "warning"
      ? "bg-warning/15 text-warning-foreground/80"
      : tone === "info"
      ? "bg-info/10 text-info"
      : "bg-primary/10 text-primary";
  return (
    <Card className="p-3 flex items-center gap-3">
      <div className={`h-10 w-10 rounded-lg flex items-center justify-center ${toneCls}`}>
        <Icon className="h-5 w-5" />
      </div>
      <div>
        <div className="text-xl font-bold leading-none">{value === undefined ? <Skeleton className="h-5 w-12" aria-label="جاري تحميل الإحصائيات" /> : value}</div>
        <div className="text-xs text-muted-foreground mt-1">{label}</div>
      </div>
    </Card>
  );
}
