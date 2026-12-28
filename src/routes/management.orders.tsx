import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Eye } from "lucide-react";
import { getHiddenOrderLines, setOrderLineHidden } from "@/lib/phif-orders.functions";
import { createFileRoute } from "@tanstack/react-router";
import { AlertCircle, CalendarDays, CheckCircle2, Clock3, Loader2, Package, RefreshCw, Search, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ReportBackLink } from "@/components/management/ReportBackLink";
import { OrdersExportButton } from "@/components/management/OrdersExportButton";
import { OrderReceiptDateEditor } from "@/components/management/OrderReceiptDateEditor";
import { PhifTrackerIdentityNotice } from "@/components/management/PhifTrackerIdentityNotice";
import { confirmedReceiptDate } from "@/lib/phif-order-receipts.helpers";
import { useSession } from "@/lib/queries";
import { itemsAnalyticsScope } from "@/lib/items-analytics-cache.helpers";
import { useStoredPhifOrders } from "@/lib/use-stored-phif-orders";
import { ORDER_DATE_BASES, ORDER_PERIODS, ORDER_STAGES, defaultOperationalOrdersFilters, supplierQuantity, ordersPeriodFilters, ordersView, type OrdersFilters } from "@/lib/phif-orders.helpers";

export const Route = createFileRoute("/management/orders")({
  component: OrdersPage,
  head: () => ({ meta: [{ title: "متابعة طلبيات PHIF - PHIF Tracker" }] }),
});
const dateLabel = (value: string | null) => value
  ? new Date(value).toLocaleDateString("ar-LY", { timeZone: "Africa/Tripoli" }) : "التاريخ غير متاح";
const statusStyle = { received: "border-emerald-200 bg-emerald-50 text-emerald-800",
  ready: "border-blue-300 bg-blue-100 text-blue-900", in_delivery: "border-sky-200 bg-sky-50 text-sky-800",
  not_approved: "border-amber-200 bg-amber-50 text-amber-900",
  review: "border-red-200 bg-red-50 text-red-800" };

// The last five characters of a PHIF order number are the part staff read aloud,
// so they stay bold and in the app's accent colour while the prefix recedes.
const ORDER_NUMBER_TAIL = 5;
function OrderNumber({ value }: { value: string }) {
  const tail = value.length > ORDER_NUMBER_TAIL ? value.slice(-ORDER_NUMBER_TAIL) : value;
  const head = value.length > ORDER_NUMBER_TAIL ? value.slice(0, -ORDER_NUMBER_TAIL) : "";
  return <bdi dir="ltr" className="font-semibold">{head}{tail && <span className="font-bold text-primary">{tail}</span>}</bdi>;
}

export function OrderLineTiming({ row }: {
  row: Pick<ReturnType<typeof ordersView>["rows"][number], "createdAt" | "status" | "receivedAt" | "receipt" | "duration">
    & Partial<Pick<ReturnType<typeof ordersView>["rows"][number], "stage" | "approvedAt" | "deliveredAt">>;
}) {
  if (row.stage) {
    const actual = row.stage === "received" ? row.receivedAt || confirmedReceiptDate(row) : null;
    return <div dir="rtl" className="min-w-0 space-y-2 text-xs leading-5">
      <p>إنشاء الطلبية: {dateLabel(row.createdAt)}</p>
      <p>موافقة المورد: {dateLabel(row.approvedAt || null)}</p>
      <p>تسليم المورد: {dateLabel(row.deliveredAt || null)}</p>
      {row.stage === "received" && <p className="text-emerald-800">تأكيد استلام الصيدلية: {dateLabel(actual)}</p>}
      <p className="text-muted-foreground">{row.duration.label}</p>
      {row.duration.days !== null ? <p className="font-semibold"><bdi className="text-2xl tabular-nums">{row.duration.days}</bdi> يومًا</p>
        : <p className="text-muted-foreground">المدة غير متاحة؛ يلزم تاريخ موافقة وتواريخ متسقة مع المرحلة.</p>}
    </div>;
  }
  const received = row.status === "received", actual = received ? confirmedReceiptDate(row) : null;
  const days = !received || actual ? row.duration.days : null;
  return <div dir="rtl" className="min-w-0 space-y-2">
    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1"><CalendarDays className="size-3 shrink-0" />إنشاء: {dateLabel(row.createdAt)}</span>
      {actual && <span className="font-semibold text-emerald-800">تاريخ الاستلام الفعلي: {dateLabel(actual)}</span>}
    </div>
    {received && !actual ? <p className="text-xs text-amber-900">تاريخ الاستلام غير محدد</p> : <div className="space-y-1">
      <p className="text-xs leading-5 text-muted-foreground">{received ? "المدة من إنشاء الطلب حتى الاستلام" : "مدة الانتظار حتى اليوم"}</p>
      {days == null ? <p className="text-xs text-amber-900">{received ? "تعذر حساب المدة من التواريخ المسجلة" : "تاريخ إنشاء الطلب غير متوفر"}</p>
        : <p className={`flex flex-wrap items-baseline gap-1.5 leading-none ${received ? "text-emerald-800" : "text-amber-900"}`}>
          <bdi dir="ltr" className="text-3xl font-bold tabular-nums leading-9">{days.toLocaleString("ar-LY")}</bdi>
          <span className="text-sm font-medium">أيام</span>
        </p>}
    </div>}
  </div>;
}

export function OrdersPage() {
  const session = useSession();
  if (session.error) return <p role="alert">تعذر التحقق من الجلسة الحالية</p>;
  if (!session.data?.unlocked) return <p role="status">جارٍ التحقق من الجلسة</p>;
  return <OrdersBody key={itemsAnalyticsScope(session.data)} scope={itemsAnalyticsScope(session.data)!} />;
}
function OrdersBody({ scope }: { scope: string }) {
  const [filters, setFilters] = useState<OrdersFilters>(defaultOperationalOrdersFilters);
  const [limit, setLimit] = useState(40);
  const report = useStoredPhifOrders(scope);
  const change = (patch: Partial<OrdersFilters>) => { setFilters(value => ({ ...value, ...patch })); setLimit(40); };
  const qc = useQueryClient(), hiddenKey = ["phif_order_hidden", scope];
  const hiddenQ = useQuery({ queryKey: hiddenKey, queryFn: () => getHiddenOrderLines(), staleTime: 30000 });
  const hidden = useMemo(() => new Set(hiddenQ.data || []), [hiddenQ.data]);
  const [showHidden, setShowHidden] = useState(false), [open, setOpen] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null);
  const lineKey = (orderId: string, lineId: string, batch: string | null) => `${orderId}:${lineId}:${batch || ""}`;
  const visibleData = useMemo(() => report.data ? { ...report.data, orders: report.data.orders.map(o => ({ ...o,
    lines: o.lines.filter(l => hidden.has(lineKey(o.id, l.id, l.batch)) === showHidden) })) } : null, [report.data, hidden, showHidden]);
  const view = useMemo(() => visibleData ? ordersView(visibleData, filters) : null, [visibleData, filters]);
  async function toggleHidden(orderId: string, lineId: string, batch: string | null, value: boolean) {
    const k = lineKey(orderId, lineId, batch); setBusy(k);
    try { await setOrderLineHidden({ data: { orderId, lineId, batch: batch || "", hidden: value } }); await qc.invalidateQueries({ queryKey: hiddenKey }); }
    finally { setBusy(null); }
  }
  const suppliers = useMemo(() => [...new Set(report.data?.orders.flatMap(order => order.lines.map(line => line.supplier).filter((s): s is string => Boolean(s))) || [])]
    .sort((a, b) => a.localeCompare(b, "ar")), [report.data]);
  return <div dir="rtl" className="min-w-0 space-y-3">
    <ReportBackLink to="/management" label="الإدارة" />
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="flex items-center gap-2 text-xl font-bold"><Truck className="size-5 shrink-0" />متابعة طلبيات PHIF</h1>
      <div className="flex gap-2">
        <Button variant="outline" disabled={report.isFetching || !report.canRefresh} onClick={() => void report.refresh()}>
          <RefreshCw className={`size-4 ${report.isFetching ? "animate-spin" : ""}`} />تحديث
        </Button>
        <OrdersExportButton filters={filters} snapshot={report.snapshot} enabled={Boolean(report.data?.canExport && report.data.complete && !view?.periodError
          && (!report.receipts || report.receipts.ready || report.receipts.missing))} />
      </div>
    </header>
    <PhifTrackerIdentityNotice access={report.manualSyncAccess} />
    {report.data && !report.central && <p role="status" className="border-y border-amber-200 py-2 text-xs text-amber-950">
      هذه نسخة احتياطية تخص هذا الحساب والنطاق فقط؛ لم تُحفظ نسخة مشتركة في Cloud بعد. لا تُنقل البيانات المحلية تلقائيًا.
    </p>}
    {report.data && <p className="text-xs text-muted-foreground">
      {report.data.totalOrders} طلبًا متاحًا · آخر مزامنة ناجحة: <strong>{new Date(report.data.fetchedAt).toLocaleString("ar-LY", { timeZone: "Africa/Tripoli" })}</strong>
      {" · "}{report.source === "live" ? "جُلبت يدويًا من PHIF وحُفظت في Cloud" : report.central ? "نسخة مشتركة محفوظة في Cloud" : "نسخة مؤقتة على هذا الجهاز فقط"}
    </p>}
    {report.sessionExpired && <p role="status" className="border-y border-amber-200 py-2 text-xs text-amber-900">
      {report.data ? "انتهت جلسة PHIF، البيانات المعروضة من آخر مزامنة" : "لا توجد جلسة PHIF سارية. سجّل الدخول إلى PHIF ثم اضغط تحديث لحفظ أول نسخة."}
    </p>}
    {report.receipts?.error && <p role="status" className="border-y border-amber-200 py-2 text-xs text-amber-900">{report.receipts.error}</p>}
    <div className="space-y-2 border-y py-3">
      <Select value={filters.dateBasis || "creation"} onValueChange={value => change({ dateBasis: value as OrdersFilters["dateBasis"] })}>
        <SelectTrigger aria-label="مرجع الفترة"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(ORDER_DATE_BASES).map(([value,label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>
      <Select value={filters.period} onValueChange={period => change(ordersPeriodFilters(period as OrdersFilters["period"]))}>
        <SelectTrigger aria-label="الفترة حسب تاريخ إنشاء الطلب"><SelectValue /></SelectTrigger>
        <SelectContent>{Object.entries(ORDER_PERIODS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>
      {filters.period === "custom" && <div className="grid min-w-0 grid-cols-2 gap-2">
        <label className="min-w-0 text-xs">من تاريخ<Input className="mt-1 min-w-0 w-full" type="date" value={filters.dateFrom} onChange={e => change({ dateFrom: e.target.value })} /></label>
        <label className="min-w-0 text-xs">إلى تاريخ<Input className="mt-1 min-w-0 w-full" type="date" value={filters.dateTo} onChange={e => change({ dateTo: e.target.value })} /></label>
      </div>}
      {filters.period !== "all" && filters.period !== "custom" && <p dir="ltr" className="text-right text-xs text-muted-foreground">{filters.dateFrom} - {filters.dateTo}</p>}
      <p className="text-xs leading-5 text-muted-foreground">{!filters.dateBasis || filters.dateBasis === "creation"
        ? "الفترة والإحصائيات حسب تاريخ إنشاء الطلب، وليس تاريخ الموافقة أو الاستلام."
        : `الفترة والإحصائيات حسب ${ORDER_DATE_BASES[filters.dateBasis]}؛ الرصد لا يثبت تاريخ الاستلام الفعلي.`}</p>
      {view?.periodError && <p role="alert" className="text-xs text-red-800">{view.periodError}</p>}
    </div>
    <div className="relative"><Search className="absolute right-3 top-3 size-4 text-muted-foreground" />
      <Input aria-label="رقم الطلب أو الدواء أو التشغيلة" placeholder="رقم الطلب أو الدواء أو التشغيلة" className="pr-9" value={filters.query} onChange={e => change({ query: e.target.value })} />
    </div>
    <div className="grid min-w-0 grid-cols-2 gap-2">
      {filters.tab === "items" && <Select value={filters.stage} onValueChange={stage => change({ stage: stage as OrdersFilters["stage"] })}>
        <SelectTrigger aria-label="حالة الصنف" className="min-w-0"><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="all">جميع الأصناف</SelectItem>{Object.entries(ORDER_STAGES).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>}
      <Select value={filters.supplier} onValueChange={supplier => change({ supplier })}>
        <SelectTrigger aria-label="المورد" className={`min-w-0 ${filters.tab !== "items" ? "col-span-2" : ""}`}><SelectValue /></SelectTrigger>
        <SelectContent className="max-w-[calc(100vw-2rem)]"><SelectItem value="all">جميع الموردين</SelectItem>{suppliers.map(s => <SelectItem className="whitespace-normal break-words" key={s} value={s}>{s}</SelectItem>)}</SelectContent>
      </Select>
      <Button type="button" variant={showHidden ? "default" : "outline"} size="sm" className="col-span-2" aria-pressed={showHidden}
        onClick={() => { setShowHidden(v => !v); setLimit(40); }}>
        <EyeOff className="size-4" />{showHidden ? `عرض المخفية (${hidden.size}) — اضغط للرجوع` : `المخفية (${hidden.size})`}
      </Button>
    </div>
    {report.isLoading && <p role="status" className="flex items-center justify-center gap-2 py-10"><Loader2 className="size-4 animate-spin" />جارٍ فتح النسخة المحفوظة بأمان</p>}
    {report.error && <p role="alert" className="border-y border-red-200 py-3 text-sm text-red-800">
      {report.error}{report.data && "؛ المعروض آخر نسخة محفوظة، ولم تُحذف أو تُستبدل."}
    </p>}
    {!report.isLoading && !report.data && !report.error && <p className="border-y py-5 text-sm text-muted-foreground">لا توجد نسخة طلبيات محفوظة لهذا الحساب على هذا الجهاز. اضغط تحديث عند توفر جلسة PHIF.</p>}
    {report.data && report.isFetching && <p role="status" className="text-xs text-muted-foreground">جارٍ تحديث حالات الطلبات</p>}
    {report.data && view && <>
      {!report.data.complete && <div role="alert" className="space-y-1 border-y border-red-200 py-3 text-sm text-red-800">
        <p className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" />التفاصيل غير مكتملة؛ الإحصائيات تشمل البنود المقروءة فقط والتصدير موقوف.</p>
        {report.data.orders.filter(o => o.detailError).map(o => <p key={o.id}>طلب {o.number}: {o.detailError}</p>)}
      </div>}
      <div aria-label="إحصائيات الفترة والبحث والمورد" className="grid grid-cols-2 gap-2 py-1 sm:grid-cols-4">
        {([
          { key: "orders", label: "عدد الطلبات", count: view.orderCount, icon: Truck },
          { key: "ready", label: "جاهزة للاستلام", count: view.stageCounts.ready, icon: Package },
          { key: "in_delivery", label: "قيد التوصيل", count: view.stageCounts.in_delivery, icon: Truck },
          { key: "not_approved", label: "قيد الانتظار", count: view.stageCounts.not_approved, icon: Clock3 },
          { key: "received", label: "أصناف مستلمة", count: view.stageCounts.received, icon: CheckCircle2 },
        ] as const).map(({ key, label, count, icon: Icon }) => {
          const selected = key === "orders" ? filters.tab === key : filters.tab === "items" && filters.stage === key;
          return <button type="button" key={key} aria-pressed={selected}
            onClick={() => change(key === "orders" ? { tab: "orders" } : { tab: "items", stage: key })}
            className={`min-w-0 space-y-1 rounded-lg border p-3 text-right text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${selected ? "border-primary bg-primary/5" : "bg-card hover:bg-muted/50"}`}>
            <span className="flex items-start gap-1.5"><Icon className="size-4 shrink-0" />{label}</span><strong className="block text-xl">{count}</strong>
          </button>;
        })}
      </div>
      <div className="grid grid-cols-1 gap-2 border-y py-3 text-sm sm:grid-cols-2">
        {(["completed", "ongoing"] as const).map(kind => <p key={kind}>
          {kind === "completed" ? "متوسط مدة الاستلام الفعلية" : "متوسط مدة الانتظار الحالية"}: {view.averages[kind].days === null ? "غير متاح" : `${Math.round(view.averages[kind].days!)} يومًا`}
          <span className="block text-xs text-muted-foreground">من موافقة المورد؛ {view.averages[kind].count} تشغيلة بتواريخ صالحة، دون كمية مورد صفر.</span>
        </p>)}
      </div>
      <Tabs dir="rtl" value={filters.tab} onValueChange={tab => change({ tab: tab as OrdersFilters["tab"], status: "all" })}>
        <TabsList aria-label="مجموعات متابعة الطلبات" className="grid h-auto w-full grid-cols-2 gap-1">
          {Object.entries({ items: "الأصناف حسب المرحلة", orders: "الطلبات" }).map(([value, label]) => <TabsTrigger key={value} value={value} className="min-w-0 whitespace-normal px-2 py-2 text-xs leading-5">
            {label}
          </TabsTrigger>)}
        </TabsList>
      <TabsContent value={filters.tab} className="space-y-3">
      {(!filters.dateBasis || filters.dateBasis === "creation") && filters.period !== "all" && view.undatedOrders > 0 && !view.periodError && <p role="status" className="text-xs text-amber-900">
        {view.undatedOrders} طلبًا بلا تاريخ إنشاء موثق؛ لا تدخل ضمن الفترة المحددة.
      </p>}
      {filters.tab === "orders" ? <div className="grid min-w-0 gap-3 md:grid-cols-2">
        {view.orders.slice(0, limit).map(order => <article key={order.id} className="min-w-0 space-y-2 rounded-lg border bg-card p-3">
          <h2 className="break-all text-sm font-bold"><OrderNumber value={order.number} /></h2>
          <p className="text-xs text-muted-foreground">إنشاء: {dateLabel(order.createdAt)}</p>
          {order.detailError ? <p className="text-xs text-red-800">{order.detailError}</p> : <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {Object.entries(ORDER_STAGES).map(([status, label]) => <span key={status}>{label}: {order.stageCounts[status as keyof typeof ORDER_STAGES]}</span>)}
          </div>}
        </article>)}
      </div> : <div className="grid min-w-0 gap-2 md:grid-cols-2">
        {view.rows.slice(0, limit).map(row => {
          const StatusIcon = row.status === "received" ? CheckCircle2 : row.status === "waiting" ? Clock3 : Package;
          const k = lineKey(row.orderId, row.id, row.batch), expanded = open === k;
          const qty = supplierQuantity(row) ?? row.requestedQuantity;
          return <article key={`${row.orderId}:${row.id}`} className="min-w-0 rounded-lg border bg-card px-3 py-2">
            <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : k)} className="block w-full min-w-0 space-y-1 text-right">
              <div className="flex items-start justify-between gap-2">
                <h2 dir="auto" className="min-w-0 break-words text-sm font-bold leading-5">{row.medicine}</h2>
                <span className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] ${statusStyle[row.stage]}`}><StatusIcon className="size-3" />{ORDER_STAGES[row.stage]}</span>
              </div>
              <p className="truncate text-xs text-muted-foreground">{row.supplier || "المورد غير مسجل"}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                <span>الكمية: <strong className="tabular-nums">{qty == null ? "—" : qty.toLocaleString("en-US")}</strong></span>
                <span>تشغيلة: <bdi className="font-semibold">{row.batch || "—"}</bdi></span>
                <span>طلب: <OrderNumber value={row.orderNumber} /></span>
                {row.duration.days == null
                  ? <span className="ms-auto font-semibold text-muted-foreground">—</span>
                  : <span className="ms-auto font-bold text-destructive"><bdi dir="ltr" className="tabular-nums">{row.duration.days.toLocaleString("ar-LY")}</bdi> يوم</span>}
              </div>
            </button>
            {expanded && <div className="mt-2 space-y-2 border-t pt-2">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>الكمية المطلوبة<strong className="block">{row.requestedQuantity == null ? "غير موثقة" : row.requestedQuantity.toLocaleString("en-US")}</strong></div>
                <div>الكمية المحددة من المورد<strong className="block">{supplierQuantity(row)?.toLocaleString("en-US") ?? "غير موثقة"}</strong></div>
                <div className="col-span-2 break-words">المورد: {row.supplier || "غير مسجل"}</div>
              </div>
              <OrderLineTiming row={row} />
              {row.status === "received" && !row.receivedAt && report.canManageReceipts && <OrderReceiptDateEditor record={row.receipt} medicine={row.medicine}
                enabled={Boolean(report.receipts?.ready)} onSaved={report.receiptSaved} />}
              <Button type="button" variant="outline" size="sm" className="w-full" disabled={busy === k}
                onClick={() => void toggleHidden(row.orderId, row.id, row.batch, !showHidden)}>
                {showHidden ? <><Eye className="size-4" />إعادة الإظهار</> : <><EyeOff className="size-4" />إخفاء من المتابعة</>}
              </Button>
            </div>}
          </article>;
        })}
      </div>}
      {(filters.tab === "orders" ? view.orders.length : view.rows.length) > limit && <Button variant="outline" className="w-full" onClick={() => setLimit(value => value + 40)}>عرض المزيد</Button>}
      {!(filters.tab === "orders" ? view.orders.length : view.rows.length) && report.data.complete && !view.periodError && <p className="py-8 text-center text-sm text-muted-foreground">{filters.tab === "orders" ? "لا توجد طلبات مطابقة للفلاتر" : "لا توجد أصناف مطابقة للفلاتر"}</p>}
      {view.orders.filter(o => !o.detailError && !o.lines.length).length > 0 && <details className="border-y py-2 text-xs text-muted-foreground">
        <summary>طلبات بلا تفاصيل أصناف محفوظة (قد تكون قيد الانتظار أو استُبعدت كمياتها الصفرية من المصدر)</summary>
        {view.orders.filter(o => !o.detailError && !o.lines.length).map(o => <p className="pt-1" key={o.id}><bdi>{o.number}</bdi> · {dateLabel(o.createdAt)} · {o.status}</p>)}
      </details>}
      </TabsContent>
      </Tabs>
      <p className="text-xs leading-5 text-muted-foreground">استُبعد {report.data.excludedZero} بندًا بكمية معتمدة صفر من قراءة المصدر لكل التاريخ. لا تظهر كمية المورد صفر في قائمة الجاهزة. المدد فروق أيام تقويمية بتوقيت ليبيا منذ موافقة المورد؛ لا تُحسب دون تواريخ صالحة، ولا يُعد تسليم المورد استلامًا للصيدلية.</p>
    </>}
  </div>;
}
