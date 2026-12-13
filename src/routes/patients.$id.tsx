import { createFileRoute, Link } from "@tanstack/react-router";
import { Gate } from "@/components/AppShell";
import { PatientDashboardBackLink } from "@/components/DashboardNavigation";
import {
  usePatient,
  usePatientHistory,
  usePatientManualArchive,
  usePatientDueTracks,
  usePatientStatuses,
  useSession,
} from "@/lib/queries";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { upsertPatient, archivePatient, restorePatient, setFollowUpStatus } from "@/lib/dispensing.functions";
import {
  addPatientInsuranceCard,
  getPatientPhifMedicationProfile,
  listPatientInsuranceCards,
  listPatientPhifInvoices,
} from "@/lib/phif-invoices.functions";
import { EditDispenseDialog } from "@/components/EditDispenseDialog";
import { toast } from "sonner";
import { DispenseDialog, RemainingConfirmDialog } from "@/components/DispenseFlow";
import { PhoneSheet } from "@/components/PhoneSheet";
import { MedicationFollowUpControl } from "@/components/MedicationFollowUpControl";
import { PatientCareSheet } from "@/components/PatientCareSheet";
import type { ExternalEvent } from "@/lib/patient-care.helpers";
import { FOLLOW_UP_MIGRATION_MESSAGE } from "@/lib/phif-medication-follow-up";
import { daysUntilDate, todayISOLocal } from "@/lib/date";
import {
  Pill,
  Building2,
  Share2,
  AlertTriangle,
  Copy,
  Pencil,
  Plus,
  CheckCircle2,
  Clock,
  MapPin,
  Phone,
  CreditCard,
  Star,
  Archive,
  ArchiveRestore,
} from "lucide-react";

export const Route = createFileRoute("/patients/$id")({
  head: () => ({ meta: [
    { title: "تفاصيل المستفيد — PHIF Tracker" },
    { name: "description", content: "سجل المستفيد والعلاجات الخاصة والصرف والمتابعة" },
    { property: "og:title", content: "تفاصيل المستفيد — PHIF Tracker" },
    { property: "og:description", content: "سجل المستفيد والعلاجات الخاصة والصرف والمتابعة" },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: () => (
    <Gate>
      <Detail />
    </Gate>
  ),
});

function todayISO() {
  return todayISOLocal();
}

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`تم نسخ ${label}`);
  } catch {
    toast.error("تعذر النسخ");
  }
}

function Detail() {
  const { id } = Route.useParams();
  const { data: patient, isLoading } = usePatient(id);
  const { data: history } = usePatientHistory(id);
  const { data: manualArchive } = usePatientManualArchive(id);
  const { data: dueTracks } = usePatientDueTracks(id);
  const { data: statuses } = usePatientStatuses();
  const { data: session } = useSession();
  const getPatientPhifInvoices = useServerFn(listPatientPhifInvoices);
  const getPhifMedicationProfile = useServerFn(getPatientPhifMedicationProfile);
  const getPatientCards = useServerFn(listPatientInsuranceCards);
  const hasTiryaqPhifAccess = session?.pharmacy?.name === "صيدلية الترياق الشافي";
  const { data: patientCards } = useQuery({
    enabled: !!id && hasTiryaqPhifAccess,
    queryKey: ["patient_insurance_cards", id],
    queryFn: () => getPatientCards({ data: { patientId: id } }),
    staleTime: 30_000,
  });
  const { data: phifInvoices } = useQuery({
    enabled: !!id && hasTiryaqPhifAccess,
    queryKey: ["patient_phif_invoices", id],
    queryFn: () => getPatientPhifInvoices({ data: { patientId: id } }),
    staleTime: 30_000,
  });
  const { data: phifMedicationProfile, isLoading: profileLoading, error: profileError, refetch: refetchProfile } = useQuery({
    enabled: !!id && hasTiryaqPhifAccess,
    queryKey: ["patient_phif_medication_profile", id],
    queryFn: () => getPhifMedicationProfile({ data: { patientId: id } }),
    staleTime: 30_000,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const status = statuses?.find((s) => s.patient_id === id);

  const nearestTrack = dueTracks?.[0];
  const isPartial = false; // Logic for Partial button will be updated inside DispenseFlow

  const [editOpen, setEditOpen] = useState(false);
  const [editFocus, setEditFocus] = useState<string | null>(null);
  const [dispenseOpen, setDispenseOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendReason, setSuspendReason] = useState("");
  const [suspendLoading, setSuspendLoading] = useState(false);
  const [editDispenseOpen, setEditDispenseOpen] = useState(false);
  const [selectedTx, setSelectedTx] = useState<any>(null);
  const [favBusy, setFavBusy] = useState(false);
  const [careMode, setCareMode] = useState<"treatment" | "external" | null>(null);
  const [externalEvent, setExternalEvent] = useState<ExternalEvent | undefined>();
  const qc = useQueryClient();
  const updatePatient = useServerFn(upsertPatient);
  const archive = useServerFn(archivePatient);
  const restore = useServerFn(restorePatient);
  const setSuspension = useServerFn(setFollowUpStatus);
  const navigate = Route.useNavigate();

  if (isLoading) return <div className="text-center py-10">جاري التحميل…</div>;
  if (!patient) return <div className="text-center py-10">المستفيد غير موجود</div>;

  const isFavorite = (patient as any).is_favorite;
  const isArchived = !!(patient as any).is_archived;

  async function toggleFavorite() {
    if (favBusy) return;
    setFavBusy(true);
    try {
      const res = await updatePatient({
        data: {
          id: patient!.id,
          patient_name: patient!.patient_name,
          is_favorite: !isFavorite,
        },
      });
      if (res.ok) {
        toast.success(isFavorite ? "تمت إزالة المستفيد من المفضلة" : "تمت إضافة المستفيد إلى المفضلة");
        qc.invalidateQueries({ queryKey: ["patient", patient!.id] });
        qc.invalidateQueries({ queryKey: ["patient_status"] });
      }
    } catch (err) {
      toast.error("حدث خطأ ما");
    } finally {
      setFavBusy(false);
    }
  }

  async function handleArchive() {
    setArchiveLoading(true);
    try {
      const res = await archive({ data: { id: patient!.id } });
      if (res.ok) {
        toast.success("تمت أرشفة المستفيد بنجاح");
        qc.invalidateQueries({ queryKey: ["patient_status"] });
        qc.invalidateQueries({ queryKey: ["patient", patient!.id] });
        navigate({ to: "/" });
      }
    } catch (err) {
      toast.error("حدث خطأ ما");
    } finally {
      setArchiveLoading(false);
    }
  }

  async function handleRestore() {
    setRestoreLoading(true);
    try {
      const res = await restore({ data: { id: patient!.id } });
      if (res.ok) {
        toast.success("تم إلغاء أرشفة المستفيد بنجاح");
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["patient", patient!.id] }),
          qc.invalidateQueries({ queryKey: ["patient_status"] }),
        ]);
      }
    } catch (err) {
      toast.error("حدث خطأ ما");
    } finally {
      setRestoreLoading(false);
    }
  }

  async function handleSuspension(suspended: boolean) {
    setSuspendLoading(true);
    try {
      const res = await setSuspension({ 
        data: { 
          id: patient!.id, 
          suspended, 
          reason: suspended ? suspendReason : null 
        } 
      });
      if (res.ok) {
        toast.success(suspended ? "تم تعليق المتابعة بنجاح" : "تم استئناف المتابعة بنجاح");
        qc.invalidateQueries({ queryKey: ["patient", patient!.id] });
        qc.invalidateQueries({ queryKey: ["patient_status"] });
        setSuspendOpen(false);
        setSuspendReason("");
      }
    } catch (err) {
      toast.error("حدث خطأ ما");
    } finally {
      setSuspendLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <PatientDashboardBackLink patientId={id} />
        <div className="flex gap-2">
          {patient.is_follow_up_suspended ? (
            <Button variant="outline" size="sm" className="text-success hover:text-success hover:bg-success/10" onClick={() => handleSuspension(false)} disabled={suspendLoading}>
              <Clock className="h-4 w-4 ml-1" /> استئناف المتابعة
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="text-warning hover:text-warning hover:bg-warning/10" onClick={() => setSuspendOpen(true)}>
              <Clock className="h-4 w-4 ml-1" /> تعليق المتابعة
            </Button>
          )}
          {isArchived ? (
            <Button variant="outline" size="sm" className="text-success hover:text-success hover:bg-success/10" onClick={handleRestore} disabled={restoreLoading}>
              <ArchiveRestore className="h-4 w-4 ml-1" /> {restoreLoading ? "جاري الاستعادة..." : "إلغاء الأرشفة"}
            </Button>
          ) : (
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive hover:bg-destructive/10" onClick={() => setArchiveConfirmOpen(true)}>
              <Archive className="h-4 w-4 ml-1" /> أرشفة المستفيد
            </Button>
          )}
        </div>
      </div>

      {/* Client info card */}
      <Card className="p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="h-12 w-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Pill className="h-6 w-6" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-bold">{patient.patient_name}</h1>
              {status?.is_shared && (
                <Badge variant="outline">
                  <Share2 className="h-3 w-3 ml-1" /> مشترك
                </Badge>
              )}
              {patient.is_follow_up_suspended && (
                <Badge className="bg-slate-500 text-white border-0">
                  <Clock className="h-3 w-3 ml-1" /> متابعة معلقة
                </Badge>
              )}
              {patient.review_status === "needs_review" && (
                <Badge className="bg-warning text-warning-foreground border-0">
                  <AlertTriangle className="h-3 w-3 ml-1" /> مراجعة
                </Badge>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                className={isFavorite ? "text-amber-600 bg-amber-50 border-amber-200" : ""}
                onClick={toggleFavorite}
                disabled={favBusy}
              >
                {isFavorite ? (
                  <Star className="h-3.5 w-3.5 ml-1 fill-current" />
                ) : (
                  <Star className="h-3.5 w-3.5 ml-1" />
                )}
                {isFavorite ? "مفضل" : "إضافة للمفضلة"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditFocus(null);
                  setEditOpen(true);
                }}
              >
                <Pencil className="h-3.5 w-3.5 ml-1" /> تعديل البيانات
              </Button>
            </div>
          </div>
        </div>

        <div className="space-y-2 text-sm">
          <InfoRow
            icon={<CreditCard className="h-4 w-4" />}
            label="رقم البطاقة"
            value={patient.insurance_card_number}
            onCopy={() =>
              patient.insurance_card_number &&
              copy(patient.insurance_card_number, "رقم البطاقة")
            }
            onAdd={() => {
              setEditFocus("insurance_card_number");
              setEditOpen(true);
            }}
            emptyLabel="لا يوجد رقم بطاقة"
            addLabel="إضافة رقم البطاقة"
          />
          {hasTiryaqPhifAccess && (
            <InsuranceCardsPanel
              patientId={patient.id}
              currentCard={patient.insurance_card_number}
              cards={patientCards?.cards ?? []}
              tableMissing={patientCards?.table_missing === true}
            />
          )}
          <InfoRow
            icon={<CreditCard className="h-4 w-4" />}
            label="الرقم الوطني"
            value={patient.national_id}
            onCopy={() =>
              patient.national_id &&
              copy(patient.national_id, "الرقم الوطني")
            }
            onAdd={() => {
              setEditFocus("national_id");
              setEditOpen(true);
            }}
            emptyLabel="لا يوجد رقم وطني"
            addLabel="إضافة الرقم الوطني"
          />
          <InfoRow
            icon={<Phone className="h-4 w-4" />}
            label="رقم الهاتف"
            value={patient.phone}
            onAction={() => patient.phone && setPhoneOpen(true)}
            actionLabel="إجراءات الاتصال"
            onAdd={() => {
              setEditFocus("phone");
              setEditOpen(true);
            }}
            emptyLabel="لا يوجد رقم هاتف"
            addLabel="إضافة رقم هاتف"
          />
          <InfoRow
            icon={<MapPin className="h-4 w-4" />}
            label="العنوان"
            value={patient.address}
            onAdd={() => {
              setEditFocus("address");
              setEditOpen(true);
            }}
            emptyLabel="لا يوجد عنوان"
            addLabel="إضافة عنوان"
          />
        </div>
      </Card>

      <Card className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">بيانات الصرف</h2>
          <StatusBadge status={nearestTrack ? "Waiting" : "Completed"} />
        </div>
        
        <div className="space-y-3">
          {patient.is_follow_up_suspended && patient.follow_up_suspension_reason && (
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-100 dark:border-amber-900/30 p-2 rounded-md text-xs text-amber-800 dark:text-amber-200 mb-2">
              <strong>سبب التعليق:</strong> {patient.follow_up_suspension_reason}
            </div>
          )}
          <Stat label="آخر تاريخ صرف" value={fmtDate(status?.last_dispensing_date)} />
          {(dueTracks ?? []).slice(0, 3).map((track, idx) => (
            <div key={track.id} className="grid grid-cols-2 gap-3 text-sm border-b pb-3 last:border-0 last:pb-0">
              <Stat label={idx === 0 ? "أقرب استحقاق" : "موعد إضافي"} value={track.next_due_date} />
              <Stat
                label="الأيام"
                value={
                  (() => {
                    const diff = daysUntilDate(track.next_due_date) ?? 0;
                    return diff >= 0 ? `متبقي ${diff} يوم` : `متأخر ${Math.abs(diff)} يوم`;
                  })()
                }
                tone={
                  (() => {
                    const diff = daysUntilDate(track.next_due_date) ?? 0;
                    return diff < 0 ? "danger" : diff <= 3 ? "warning" : "muted";
                  })()
                }
              />
            </div>
          ))}
          
          {dueTracks && dueTracks.length > 3 && (
            <div className="text-xs text-center text-muted-foreground bg-muted/50 py-1 rounded">
              +{dueTracks.length - 3} مواعيد استحقاق أخرى نشطة
            </div>
          )}

          {(!dueTracks || dueTracks.length === 0) && (
            <div className="grid grid-cols-2 gap-3 text-sm">
              <Stat label="آخر تاريخ صرف" value={fmtDate(status?.last_dispensing_date)} />
              <Stat label="الحالة" value="لا يوجد مواعيد نشطة" tone="muted" />
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button variant="outline" onClick={() => { setExternalEvent(undefined); setCareMode("treatment"); }}><Pill className="ml-2 h-4 w-4" />إدارة العلاجات الخاصة</Button>
            <Button variant="outline" onClick={() => { setExternalEvent(undefined); setCareMode("external"); }}><Building2 className="ml-2 h-4 w-4" />صرف في صيدلية أخرى</Button>
          </div>
          {hasTiryaqPhifAccess && (phifMedicationProfile?.items?.length ?? 0) > 0 && (
            <div className="rounded-md border border-cyan-200 bg-cyan-50 p-2 text-xs text-cyan-900">
              توجد فواتير PHIF محفوظة لهذا المستفيد. استخدم "تم الصرف" فقط عند وجود صرف يدوي جديد غير مسجل في PHIF.
            </div>
          )}
          <Button
            className="w-full h-14 text-base"
            onClick={() => setDispenseOpen(true)}
          >
            <CheckCircle2 className="h-5 w-5 ml-2" /> تم الصرف
          </Button>
        </div>
      </Card>

      {/* History */}
      <Card className="p-4">
        <h2 className="font-semibold mb-3">سجل الصرف</h2>
        <div className="space-y-2">
          {(history ?? []).map((h: any) => (
            <div key={h.id} className={`border-b pb-2 last:border-0 ${h.is_cancelled ? 'opacity-50 grayscale' : ''}`}>
              <div className="flex items-center gap-2">
                <div className="text-xs w-20 text-muted-foreground shrink-0">
                  {new Date(h.dispensing_date).toLocaleDateString("en-GB")}
                </div>
                <Badge
                  className={`border-0 ${
                    h.source === "external"
                      ? "bg-primary/10 text-primary"
                      : h.source === "phif"
                      ? "bg-cyan-700 text-white"
                      : h.is_cancelled
                      ? "bg-slate-500 text-white"
                      : h.transaction_type === "Partial"
                      ? "bg-info text-info-foreground"
                      : h.transaction_type === "Remaining"
                      ? "bg-warning text-warning-foreground"
                      : "bg-success text-success-foreground"
                  }`}
                >
                  {h.source === "external"
                    ? h.is_cancelled ? "صرف خارجي ملغى" : "صرف خارجي كامل"
                    : h.source === "phif"
                    ? "PHIF"
                    : h.is_cancelled
                    ? "ملغاة"
                    : h.transaction_type === "Partial"
                    ? "صرف جزئي"
                    : h.transaction_type === "Remaining"
                    ? "صرف متبقي"
                    : "صرف كامل"}
                </Badge>
                <div className="flex-1 text-sm truncate">
                  <Building2 className="h-3.5 w-3.5 inline ml-1 text-muted-foreground" />
                  {h.pharmacies?.name ?? "—"}
                </div>
                {h.source === "external" && !h.is_cancelled && <Button size="sm" variant="outline" onClick={() => {
                  setExternalEvent({ ...h, id: h.external_event_id, dispensing_date: h.dispensing_date.slice(0, 10) });
                  setCareMode("external");
                }}>تعديل / إلغاء</Button>}
                {h.source !== "phif" && h.source !== "external" && !h.is_cancelled && (
                  <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => {
                    setSelectedTx(h);
                    setEditDispenseOpen(true);
                  }}>
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
              {h.source !== "phif" && h.notes && (
                <div className="text-xs text-muted-foreground mt-1 pr-20">{h.notes}</div>
              )}
              {h.source === "phif" && h.invoice_id && (
                <div className="mt-1 pr-20 text-xs space-y-1">
                  <div className="text-muted-foreground">
                    {h.invoice_number || h.invoice_key ? `فاتورة ${h.invoice_number || h.invoice_key}` : "فاتورة PHIF"} · {h.items_dispensed ?? 0} صنف
                  </div>
                  <Link to="/phif-invoices/$id" params={{ id: h.invoice_id }} className="font-semibold text-cyan-700 hover:underline">
                    فتح فاتورة PHIF {h.invoice_number || h.invoice_key || ""}
                  </Link>
                  {h.reconciliation_status === "needs_review" && (
                    <Badge variant="outline" className="mr-2 text-[10px] border-warning text-warning">
                      يحتاج مراجعة ازدواج
                    </Badge>
                  )}
                </div>
              )}
              {h.is_cancelled && h.cancellation_reason && (
                <div className="text-[10px] text-destructive italic mt-0.5 pr-20">سبب الإلغاء: {h.cancellation_reason}</div>
              )}
            </div>
          ))}
          {(history ?? []).length === 0 && (
            <div className="text-sm text-muted-foreground text-center py-4">لا توجد سجلات</div>
          )}
        </div>
      </Card>

      {hasTiryaqPhifAccess && (manualArchive?.length ?? 0) > 0 && (
        <Card className="p-4">
          <details>
            <summary className="cursor-pointer list-none font-semibold">
              أرشيف الصرف اليدوي القديم
              <Badge variant="secondary" className="mr-2">{manualArchive?.length ?? 0}</Badge>
            </summary>
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
              هذه السجلات محفوظة للمراجعة فقط ولا تدخل في آخر صرف أو الاستحقاقات التشغيلية للترياق.
            </div>
            <div className="mt-3 space-y-2">
              {(manualArchive ?? []).map((h: any) => (
                <div key={h.id} className="rounded-md border p-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-muted-foreground">{new Date(h.dispensing_date).toLocaleDateString("en-GB")}</span>
                    <Badge variant="outline">{h.transaction_type}</Badge>
                    {h.is_cancelled && <Badge variant="destructive">ملغاة</Badge>}
                  </div>
                  {h.notes && <div className="mt-1 text-xs text-muted-foreground">{h.notes}</div>}
                </div>
              ))}
            </div>
          </details>
        </Card>
      )}

      {hasTiryaqPhifAccess && (
        profileError ? <Card className="space-y-2 p-3" role="alert">
          <p className="text-sm text-destructive">تعذر تحميل الملف الدوائي وحالات المتابعة.</p>
          <Button variant="outline" onClick={() => refetchProfile()}>إعادة المحاولة</Button>
        </Card> : profileLoading ? <Card className="p-3 text-sm text-muted-foreground">جار تحميل الملف الدوائي...</Card> :
        <CompactPhifMedicationProfileCard profile={phifMedicationProfile} patientId={id} />
      )}

      {hasTiryaqPhifAccess && (
        <Card className="p-4">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="font-semibold">فواتير PHIF</h2>
            <Badge variant="secondary">{phifInvoices?.length ?? 0}</Badge>
          </div>
          <div className="space-y-2">
            {(phifInvoices ?? []).map((invoice: any) => (
              <Link
                key={invoice.id}
                to="/phif-invoices/$id"
                params={{ id: invoice.id }}
                className="block rounded-md border p-2 text-sm hover:bg-accent/50"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{invoice.invoice_number || invoice.invoice_key}</span>
                  <span className="text-muted-foreground">{fmtDate(invoice.dispensing_date)}</span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{invoice.item_count} صنف</span>
                  <span>{invoice.status || "بدون حالة"}</span>
                  <span>{invoice.match_status === "matched" ? "مطابق" : "غير مطابق"}</span>
                </div>
              </Link>
            ))}
            {(phifInvoices ?? []).length === 0 && (
              <div className="text-sm text-muted-foreground text-center py-4">لا توجد فواتير PHIF محفوظة لهذا المستفيد</div>
            )}
          </div>
        </Card>
      )}

      <EditPatientDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        patient={patient}
        focusField={editFocus}
      />

      <DispenseDialog
        open={dispenseOpen}
        onOpenChange={setDispenseOpen}
        patientId={patient.id}
        patientName={patient.patient_name}
        cardNumber={patient.insurance_card_number}
      />


      {patient?.phone && (
        <PhoneSheet 
          open={phoneOpen} 
          onOpenChange={setPhoneOpen} 
          patient={{
            patient_id: patient.id,
            patient_name: patient.patient_name,
            phone: patient.phone,
            remaining_days: status?.remaining_days,
            current_cycle_status: "Waiting",
          }}
          pharmacy={session?.unlocked ? { 
            id: session.pharmacy.id, 
            name: session.pharmacy.name, 
            address: (session.pharmacy as any).address 
          } : undefined}
        />
      )}

      {/* Suspend Follow-up Dialog */}
      <Dialog open={suspendOpen} onOpenChange={setSuspendOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>تعليق متابعة المستفيد</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="suspend-reason">سبب تعليق المتابعة (اختياري)</Label>
              <Input
                id="suspend-reason"
                placeholder="مثال: يصرف حالياً من صيدلية أخرى"
                value={suspendReason}
                onChange={(e) => setSuspendReason(e.target.value)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              سيتم استبعاد المستفيد من قوائم المتابعة اليومية والإحصائيات، مع الاحتفاظ بكافة بياناته وسجله التاريخي.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setSuspendOpen(false)}>إلغاء</Button>
            <Button 
              variant="outline" 
              onClick={() => handleSuspension(true)} 
              disabled={suspendLoading}
              className="text-warning border-warning hover:bg-warning/10"
            >
              {suspendLoading ? "جاري التعليق..." : "تعليق المتابعة"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>أرشفة المستفيد</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="flex items-center gap-3 text-destructive">
              <AlertTriangle className="h-6 w-6" />
              <p className="font-semibold text-sm">سيتم إخفاء المستفيد من القائمة العادية. هل أنت متأكد؟</p>
            </div>
            <p className="text-xs text-muted-foreground">
              هذا الإجراء لا يحذف بيانات المستفيد. يمكن العثور عليه لاحقًا عبر البحث أو فلتر المؤرشفين واستعادته عند الحاجة.
            </p>
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="ghost" onClick={() => setArchiveConfirmOpen(false)}>إلغاء</Button>
            <Button variant="destructive" onClick={handleArchive} disabled={archiveLoading}>
              {archiveLoading ? "جاري الأرشفة..." : "نعم، أرشفة المستفيد"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {careMode && <PatientCareSheet patientId={id} patientName={patient.patient_name} mode={careMode} initialEvent={externalEvent} onClose={() => { setCareMode(null); setExternalEvent(undefined); }} />}
      {selectedTx && selectedTx.source !== "external" && (
        <EditDispenseDialog
          open={editDispenseOpen}
          onOpenChange={setEditDispenseOpen}
          transaction={selectedTx}
          patientId={id}
        />
      )}
    </div>
  );
}

function fmtDate(d: string | null | undefined) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-GB");
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { text: string; cls: string }> = {
    Completed: { text: "مكتمل", cls: "bg-success text-success-foreground" },
    Partial: { text: "صرف جزئي", cls: "bg-info text-info-foreground" },
    Waiting: { text: "بانتظار الصرف", cls: "bg-secondary text-secondary-foreground" },
  };
  const s = map[status] ?? map.Waiting;
  return <Badge className={`border-0 ${s.cls}`}>{s.text}</Badge>;
}

function Stat({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: string;
  tone?: "danger" | "warning" | "muted";
  icon?: React.ReactNode;
}) {
  const toneCls =
    tone === "danger"
      ? "text-destructive"
      : tone === "warning"
      ? "text-warning"
      : "text-foreground";
  return (
    <div className="rounded-lg border p-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className={`font-semibold text-sm flex items-center gap-1 ${toneCls}`}>
        {icon}
        <span className="truncate">{value}</span>
      </div>
    </div>
  );
}

function InfoRow({
  icon,
  label,
  value,
  onCopy,
  onAction,
  actionLabel,
  onAdd,
  emptyLabel,
  addLabel,
}: {
  icon: React.ReactNode;
  label: string;
  value: string | null | undefined;
  onCopy?: () => void;
  onAction?: () => void;
  actionLabel?: string;
  onAdd: () => void;
  emptyLabel: string;
  addLabel: string;
}) {
  if (value) {
    return (
      <div className="flex items-center gap-2 rounded-lg border p-2">
        <span className="text-muted-foreground">{icon}</span>
        <button
          onClick={onAction}
          disabled={!onAction}
          className="flex-1 min-w-0 text-right disabled:cursor-default"
        >
          <div className="text-[11px] text-muted-foreground">{label}</div>
          <div className={`text-sm font-medium truncate ${onAction ? "text-cyan-700 dark:text-cyan-400" : ""}`} dir="ltr">
            {value}
          </div>
        </button>
        {onCopy && (
          <Button size="icon" variant="ghost" onClick={onCopy} aria-label={`نسخ ${label}`}>
            <Copy className="h-4 w-4" />
          </Button>
        )}
        {actionLabel && onAction && (
          <Button size="icon" variant="ghost" onClick={onAction} aria-label={actionLabel}>
            <Phone className="h-4 w-4" />
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-dashed p-2">
      <span className="text-muted-foreground">{icon}</span>
      <div className="flex-1 text-sm text-muted-foreground">{emptyLabel}</div>
      <Button size="sm" variant="outline" onClick={onAdd}>
        <Plus className="h-3.5 w-3.5 ml-1" /> {addLabel}
      </Button>
    </div>
  );
}

function InsuranceCardsPanel({
  patientId,
  currentCard,
  cards,
  tableMissing,
}: {
  patientId: string;
  currentCard: string | null | undefined;
  cards: { card_number: string; status: "current" | "previous"; source?: string | null; linked_at?: string | null; retired_at?: string | null }[];
  tableMissing: boolean;
}) {
  const [newCard, setNewCard] = useState("");
  const [busy, setBusy] = useState(false);
  const addCard = useServerFn(addPatientInsuranceCard);
  const qc = useQueryClient();
  const uniqueCards = cards.length > 0
    ? cards
    : currentCard
    ? [{ card_number: currentCard, status: "current" as const }]
    : [];

  async function confirmCard() {
    const card = newCard.trim();
    if (!card) {
      toast.error("رقم البطاقة مطلوب");
      return;
    }
    setBusy(true);
    try {
      const result = await addCard({
        data: {
          patient_id: patientId,
          insurance_card_number: card,
          make_current: true,
        },
      });
      if (!result.ok) {
        toast.error("تعذر ربط رقم البطاقة");
        return;
      }
      toast.success("تم ربط رقم البطاقة بالمستفيد");
      setNewCard("");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["patient", patientId] }),
        qc.invalidateQueries({ queryKey: ["patient_status"] }),
        qc.invalidateQueries({ queryKey: ["patient_insurance_cards", patientId] }),
        qc.invalidateQueries({ queryKey: ["patient_phif_invoices", patientId] }),
        qc.invalidateQueries({ queryKey: ["patient_phif_medication_profile", patientId] }),
      ]);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">بطاقات التأمين المرتبطة</div>
        {tableMissing && (
          <Badge variant="outline" className="border-warning/40 text-warning">
            migration مطلوب
          </Badge>
        )}
      </div>
      {tableMissing && (
        <div className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
          جدول بطاقات المستفيد غير مطبق بعد. ستظهر البطاقة الحالية فقط، ولن يتم حفظ ربط بطاقة جديدة قبل تطبيق migration.
        </div>
      )}
      <div className="grid gap-2">
        {uniqueCards.map((card) => {
          const previous = card.status === "previous";
          return (
            <div
              key={card.card_number}
              className={`flex items-center gap-2 rounded-md border p-2 ${previous ? "bg-muted/40 text-muted-foreground" : "bg-background"}`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[11px] text-muted-foreground">{previous ? "بطاقة سابقة" : "البطاقة الحالية"}</div>
                <div className="font-medium tracking-wide" dir="ltr">{card.card_number}</div>
              </div>
              {previous && <Badge variant="secondary">بطاقة سابقة</Badge>}
              <Button size="icon" variant="ghost" onClick={() => copy(card.card_number, "رقم البطاقة")} aria-label="نسخ رقم البطاقة">
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          );
        })}
        {uniqueCards.length === 0 && <div className="text-xs text-muted-foreground">لا توجد بطاقات مرتبطة بعد.</div>}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={newCard}
          onChange={(event) => setNewCard(event.target.value)}
          placeholder="رقم بطاقة جديد"
          dir="ltr"
          inputMode="numeric"
          maxLength={60}
        />
        <Button onClick={confirmCard} disabled={busy || tableMissing} className="shrink-0">
          {busy ? "جار الحفظ..." : "تأكيد ربط بطاقة جديدة"}
        </Button>
      </div>
    </div>
  );
}

function CompactPhifMedicationProfileCard({ profile, patientId }: { profile: any; patientId: string }) {
  const items = profile?.items ?? [];
  const activeItems = items.filter((item: any) => item.follow_up_status !== "stopped");
  const stoppedItems = items.filter((item: any) => item.follow_up_status === "stopped");
  const newDispensingCount = stoppedItems.filter((item: any) => item.new_dispensing_while_stopped).length;
  const reconciliation = profile?.reconciliation ?? [];
  return (
    <Card className="p-3">
      <details className="group">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3">
          <h2 className="min-w-0 text-sm font-semibold">
            الملف الدوائي - PHIF · {activeItems.length} أصناف نشطة
            {stoppedItems.length > 0 ? ` · ${stoppedItems.length} موقوفة` : ""}
            {profile?.nearest_due_date ? ` · أقرب استحقاق ${fmtDate(profile.nearest_due_date)}` : ""}
          </h2>
          <Badge variant="secondary" className="group-open:hidden">عرض التفاصيل</Badge>
          <Badge variant="outline" className="hidden group-open:inline-flex">إخفاء التفاصيل</Badge>
          {newDispensingCount > 0 && <Badge variant="outline" className="border-amber-500 text-amber-800">صرف جديد لـ{newDispensingCount} صنف موقوف · للمراجعة</Badge>}
        </summary>

        <div className="mt-3 space-y-3">
          {profile?.follow_up_available === false && <p role="status" className="text-xs text-amber-800">{FOLLOW_UP_MIGRATION_MESSAGE}</p>}
          {[{ name: "الأدوية النشطة", items: activeItems }, { name: "الأدوية الموقوفة", items: stoppedItems }].map((group) => <div key={group.name} className="space-y-2">
            {group.items.length > 0 && <h3 className="text-xs font-semibold text-muted-foreground">{group.name}</h3>}
            {group.items.map((item: any) => (
              <details
                key={item.identity_key}
                className={`group/item rounded-lg border p-2.5 ${item.needs_review ? "border-warning/30 bg-warning/10" : "bg-background"}`}
              >
                <summary className="flex cursor-pointer list-none items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="whitespace-normal break-words text-sm font-semibold leading-snug text-slate-950 [overflow-wrap:anywhere]" dir="ltr">
                      {phifMedicationName(item)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      آخر صرف: {fmtDate(item.latest_dispensing_date)} · الكمية: {item.latest_quantity === null ? "—" : String(item.latest_quantity)}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {item.follow_up_status === "stopped" ? `المتابعة موقوفة منذ ${fmtDate(item.stopped_at)}` : `الاستحقاق: ${fmtDate(item.next_due_date)} · ${formatDueDelta(item.days_until_due)}`}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {item.needs_review && <Badge className="border-0 bg-warning text-warning-foreground">مراجعة</Badge>}
                    <span className="text-xs text-muted-foreground transition-transform group-open/item:rotate-90">‹</span>
                  </div>
                </summary>

                <div className="mt-3 space-y-2 border-t pt-2">
                  {item.follow_up_status === "stopped" && <p className="break-words text-xs text-muted-foreground">سبب الإيقاف: {item.stopped_reason}</p>}
                  {item.new_dispensing_while_stopped && <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">ورد صرف PHIF جديد لهذا الصنف بعد إيقاف متابعته. يحتاج مراجعة؛ لم تُعد المتابعة تلقائيًا.</p>}
                  <MedicationFollowUpControl patientId={patientId} item={item} available={profile?.follow_up_available === true} />
                  {item.review_reasons?.length > 0 && (
                    <div className="text-xs text-warning">{item.review_reasons.join("، ")}</div>
                  )}

                  <div className="grid grid-cols-2 gap-2 text-xs md:grid-cols-4">
                    <Stat label="آخر صرف PHIF" value={fmtDate(item.latest_dispensing_date)} />
                    <Stat label="الاستحقاق القادم" value={item.follow_up_status === "stopped" ? "المتابعة موقوفة" : fmtDate(item.next_due_date)} />
                    <Stat
                      label="الأيام"
                      value={item.follow_up_status === "stopped" ? "—" : formatDueDelta(item.days_until_due)}
                      tone={item.follow_up_status === "stopped" || item.days_until_due === null ? "muted" : item.days_until_due < 0 ? "danger" : item.days_until_due <= 3 ? "warning" : "muted"}
                    />
                    <Stat label="الكمية" value={item.latest_quantity === null ? "—" : String(item.latest_quantity)} />
                  </div>

                  <details>
                    <summary className="cursor-pointer text-xs font-medium text-muted-foreground">حركات الصرف والفواتير الأصلية</summary>
                    <div className="mt-2 space-y-2">
                      {item.movements.map((movement: any) => (
                        <Link
                          key={`${item.identity_key}-${movement.invoice_id}-${movement.dispensing_date}`}
                          to="/phif-invoices/$id"
                          params={{ id: movement.invoice_id }}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background p-2 text-xs hover:bg-accent/50"
                        >
                          <span className="font-medium">{movement.invoice_number || movement.invoice_key}</span>
                          <span className="text-muted-foreground">{fmtDate(movement.dispensing_date)}</span>
                          <span className="text-muted-foreground" dir="ltr">{phifMovementName(movement)}</span>
                          <span className="text-muted-foreground">كمية: {movement.quantity ?? "—"}</span>
                        </Link>
                      ))}
                    </div>
                  </details>
                </div>
              </details>
            ))}

            {items.length === 0 && group.name === "الأدوية النشطة" && (
              <div className="py-4 text-center text-sm text-muted-foreground">لا توجد أصناف PHIF مرتبطة بهذا المستفيد بعد</div>
            )}
          </div>)}

          <div className="border-t pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">معاينة التسوية مع الصرف اليدوي</h3>
              <Badge variant="outline">{reconciliation.length}</Badge>
            </div>
            <div className="space-y-2">
              {reconciliation.slice(0, 8).map((row: any, index: number) => (
                <div key={`${row.kind}-${index}`} className="rounded-md border p-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="secondary">{reconciliationLabel(row.kind)}</Badge>
                    <span className="text-muted-foreground">يدوي: {fmtDate(row.manual_date)} / PHIF: {fmtDate(row.phif_date)}</span>
                  </div>
                  <div className="mt-1 text-muted-foreground">{row.reason}</div>
                </div>
              ))}
              {reconciliation.length === 0 && (
                <div className="py-2 text-center text-xs text-muted-foreground">لا توجد بيانات كافية لمعاينة التسوية</div>
              )}
            </div>
          </div>
        </div>
      </details>
    </Card>
  );
}

function PhifMedicationProfileCard({ profile }: { profile: any }) {
  const items = profile?.items ?? [];
  const reconciliation = profile?.reconciliation ?? [];
  return (
    <Card className="p-3">
      <details className="group">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">الملف الدوائي PHIF</h2>
          <p className="text-xs text-muted-foreground">
            {items.length} صنف{profile?.nearest_due_date ? ` · أقرب استحقاق ${fmtDate(profile.nearest_due_date)}` : ""}
          </p>
        </div>
        <Badge variant="secondary" className="group-open:hidden">عرض التفاصيل</Badge>
        <Badge variant="outline" className="hidden group-open:inline-flex">إخفاء التفاصيل</Badge>
      </summary>

      <div className="mt-4 space-y-4">

      {profile?.nearest_due_date && (
        <div className="rounded-lg border bg-muted/30 p-3 text-sm">
          <div className="text-xs text-muted-foreground">أقرب استحقاق PHIF</div>
          <div className="mt-1 font-semibold">
            {fmtDate(profile.nearest_due_date)} - {profile.nearest_due_item_count ?? profile.nearest_due_items?.length ?? 0} صنف
          </div>
        </div>
      )}

      <div className="space-y-3">
        {items.map((item: any) => (
          <div key={item.identity_key} className="rounded-lg border p-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold" dir="ltr">{phifMedicationName(item)}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {[item.active_ingredient, item.strength, item.dosage_form].filter(Boolean).join(" · ") || "بيانات الصنف غير مكتملة"}
                </div>
              </div>
              {item.needs_review && <Badge className="border-0 bg-warning text-warning-foreground">مطابقة الصنف تحتاج مراجعة</Badge>}
            </div>

            <div className="mt-2 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              <Stat label="آخر صرف PHIF" value={fmtDate(item.latest_dispensing_date)} />
              <Stat label="الاستحقاق القادم" value={fmtDate(item.next_due_date)} />
              <Stat
                label="الأيام"
                value={formatDueDelta(item.days_until_due)}
                tone={item.days_until_due === null ? "muted" : item.days_until_due < 0 ? "danger" : item.days_until_due <= 3 ? "warning" : "muted"}
              />
              <Stat label="الكمية" value={item.latest_quantity === null ? "—" : String(item.latest_quantity)} />
            </div>

            {item.review_reasons?.length > 0 && (
              <div className="mt-2 rounded-md bg-warning/10 p-2 text-xs text-warning">
                مطابقة الصنف تحتاج مراجعة ولا تعني أن الفاتورة غير صحيحة. {item.review_reasons.join("، ")}
              </div>
            )}

            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">حركات الصرف والفواتير الأصلية</summary>
              <div className="mt-2 space-y-2">
              {item.movements.map((movement: any) => (
                <Link
                  key={`${item.identity_key}-${movement.invoice_id}-${movement.dispensing_date}`}
                  to="/phif-invoices/$id"
                  params={{ id: movement.invoice_id }}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background p-2 text-xs hover:bg-accent/50"
                >
                  <span className="font-medium">{movement.invoice_number || movement.invoice_key}</span>
                  <span className="text-muted-foreground">{fmtDate(movement.dispensing_date)}</span>
                  <span className="text-muted-foreground" dir="ltr">{phifMovementName(movement)}</span>
                  <span className="text-muted-foreground">كمية: {movement.quantity ?? "—"}</span>
                </Link>
              ))}
              </div>
            </details>
          </div>
        ))}

        {items.length === 0 && (
          <div className="text-sm text-muted-foreground text-center py-4">لا توجد أصناف PHIF مرتبطة بهذا المستفيد بعد</div>
        )}
      </div>

      <div className="border-t pt-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">معاينة التسوية مع الصرف اليدوي</h3>
          <Badge variant="outline">{reconciliation.length}</Badge>
        </div>
        <div className="space-y-2">
          {reconciliation.slice(0, 8).map((row: any, index: number) => (
            <div key={`${row.kind}-${index}`} className="rounded-md border p-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Badge variant="secondary">{reconciliationLabel(row.kind)}</Badge>
                <span className="text-muted-foreground">يدوي: {fmtDate(row.manual_date)} / PHIF: {fmtDate(row.phif_date)}</span>
              </div>
              <div className="mt-1 text-muted-foreground">{row.reason}</div>
            </div>
          ))}
          {reconciliation.length === 0 && (
            <div className="text-xs text-muted-foreground text-center py-2">لا توجد بيانات كافية لمعاينة التسوية</div>
          )}
        </div>
      </div>
      </div>
      </details>
    </Card>
  );
}

function phifMedicationName(item: any) {
  return [item.active_ingredient, item.strength].filter(Boolean).join(" ") || "صنف PHIF";
}

function phifMovementName(movement: any) {
  const scientific = [movement.active_ingredient, movement.strength].filter(Boolean).join(" ") || "صنف PHIF";
  if (movement.source_classification === "phif-supplier") return `${scientific} — PHIF Supplier`;
  return [scientific, movement.brand].filter(Boolean).join(" — ");
}

function formatDueDelta(value: number | null) {
  if (value === null) return "—";
  if (value < 0) return `متأخر ${Math.abs(value)} يوم`;
  if (value === 0) return "اليوم";
  return `متبقٍ ${value} يوم`;
}

function reconciliationLabel(kind: string) {
  const labels: Record<string, string> = {
    manual_matches_phif: "مطابقة محتملة",
    date_mismatch: "اختلاف تاريخ",
    phif_without_manual: "فاتورة بلا صرف يدوي",
    manual_without_phif: "صرف يدوي بلا PHIF",
    ambiguous: "ملتبس",
  };
  return labels[kind] ?? "مراجعة";
}

function EditPatientDialog({
  open,
  onOpenChange,
  patient,
  focusField,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  patient: any;
  focusField: string | null;
}) {
  const [name, setName] = useState(patient.patient_name ?? "");
  const [card, setCard] = useState(patient.insurance_card_number ?? "");
  const [phone, setPhone] = useState(patient.phone ?? "");
  const [address, setAddress] = useState(patient.address ?? "");
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const upsert = useServerFn(upsertPatient);

  useEffect(() => {
    if (open) {
      setName(patient.patient_name ?? "");
      setCard(patient.insurance_card_number ?? "");
      setPhone(patient.phone ?? "");
      setAddress(patient.address ?? "");
    }
  }, [open, patient]);

  async function save() {
    if (!name.trim()) {
      toast.error("الاسم مطلوب");
      return;
    }
    setBusy(true);
    try {
      const res = await upsert({
        data: {
          id: patient.id,
          patient_name: name.trim(),
          insurance_card_number: card.trim() || null,
          phone: phone.trim() || null,
          address: address.trim() || null,
        },
      });
      if (!res.ok) {
        toast.error("تعذر حفظ التعديلات");
        return;
      }
      toast.success("تم حفظ البيانات");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["patient", patient.id] }),
        qc.invalidateQueries({ queryKey: ["patient_status"] }),
      ]);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>تعديل البيانات</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>الاسم</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus={focusField === null || focusField === "patient_name"} />
          </div>
          <div>
            <Label>رقم البطاقة</Label>
            <Input
              value={card}
              onChange={(e) => setCard(e.target.value)}
              maxLength={60}
              dir="ltr"
              inputMode="numeric"
              autoFocus={focusField === "insurance_card_number"}
            />
          </div>
          <div>
            <Label>رقم الهاتف</Label>
            <Input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              maxLength={40}
              dir="ltr"
              inputMode="tel"
              autoFocus={focusField === "phone"}
            />
          </div>
          <div>
            <Label>العنوان</Label>
            <Textarea
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              maxLength={500}
              autoFocus={focusField === "address"}
            />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            إلغاء
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? "جاري الحفظ…" : "حفظ"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

