import { useState } from "react";
import { Pill, Plus, Pencil, Trash2, Building2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { usePatientCare, usePatientCareMutation } from "@/lib/patient-care.queries";
import { useSession, usePatientDueTracks } from "@/lib/queries";
import { hasPermission } from "@/lib/user-permissions";
import { treatmentInput, externalInput, libyaToday, type ExternalEvent } from "@/lib/patient-care.helpers";

type Treatment = {
  id: string; version: number; medicine_name: string; strength: string | null;
  manufacturer: string | null; treatment_type: "additional" | "alternative";
  alternative_for: string | null; notes: string | null;
};
type Draft = { id: string; version: number; values: Record<string, string> };
type Removal = { id: string; version: number; label: string };

/** Mounted only while open: card counts come from the existing patient list read. */
export function PatientCareSheet({ patientId, patientName, mode, onClose, initialEvent }: {
  patientId: string; patientName: string; mode: "treatment" | "external";
  onClose: () => void; initialEvent?: ExternalEvent | undefined;
}) {
  const { data: session } = useSession();
  const care = usePatientCare(patientId, session?.pharmacy?.id ?? "");
  const { data: tracks } = usePatientDueTracks(patientId, mode === "external");
  const mutation = usePatientCareMutation();
  const allowed = !!session?.unlocked && (session.pharmacy.name !== "صيدلية الترياق الشافي" ||
    !session.user || session.user.role === "legacy" || hasPermission(session.user.role, session.user.permissions, "dispensing_write"));
  const [draft, setDraft] = useState<Draft | null>(() => initialEvent ? eventDraft(initialEvent) : null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [error, setError] = useState("");
  const treatments: Treatment[] = care.data?.treatments ?? [];
  const events: ExternalEvent[] = care.data?.events ?? [];
  const available = care.data?.available === true && !care.isError;
  const busy = mutation.isPending;

  function add() {
    setError(""); setRemoval(null);
    // Generated once per new record, retained after a failed request and on retries.
    setDraft({ id: crypto.randomUUID(), version: 0, values: mode === "treatment" ? {
      medicine_name: "", strength: "", manufacturer: "", treatment_type: "additional", alternative_for: "", notes: "",
    } : { dispensing_date: libyaToday(), pharmacy_name: "", notes: "" } });
  }
  function editTreatment(t: Treatment) {
    setError(""); setRemoval(null);
    setDraft({ id: t.id, version: t.version, values: { medicine_name: t.medicine_name,
      strength: t.strength ?? "", manufacturer: t.manufacturer ?? "", treatment_type: t.treatment_type,
      alternative_for: t.alternative_for ?? "", notes: t.notes ?? "" } });
  }
  function change(key: string, value: string) {
    setDraft(old => old ? { ...old, values: { ...old.values, [key]: value } } : old);
  }
  async function save(operation: "save" | "remove") {
    const record = operation === "remove" ? removal : draft;
    if (!record || busy || !available || !allowed) return;
    setError("");
    if (!Number.isInteger(record.version)) { setError("تعذر تحديد إصدار السجل. أعد تحميل البيانات قبل الحفظ."); return; }
    const raw = mode === "treatment" && draft ? { ...draft.values,
      alternative_for: draft.values["treatment_type"] === "alternative" ? draft.values["alternative_for"] : null,
    } : draft?.values;
    const parsed = (mode === "treatment" ? treatmentInput : externalInput).safeParse(raw);
    if (operation === "save" && !parsed.success) {
      setError(mode === "treatment" ? "أدخل اسم الدواء والعلاج المستبدل للنوع البديل، والتزم بطول الحقول المحدد." : "أدخل تاريخ صرف صحيحًا لا يتجاوز اليوم، والتزم بطول الحقول المحدد."); return;
    }
    try {
      await mutation.mutateAsync({ patient_id: patientId, id: record.id, version: record.version,
        kind: mode, operation, values: operation === "remove" ? {} : parsed.success ? parsed.data : {} });
      setDraft(null); setRemoval(null);
      toast.success(operation === "remove" ? mode === "treatment" ? "تم حذف العلاج" : "تم إلغاء الصرف الخارجي وتحديث الاستحقاق" : "تم الحفظ وتحديث بيانات المستفيد");
    } catch (err) {
      setError(err instanceof Error && /يوجد تسجيل|تغير السجل|تعذر حفظ بيانات/.test(err.message)
        ? err.message : "تعذر الحفظ. تحقق من الاتصال والصلاحية ثم حاول مجددًا؛ لم يتم إغلاق النموذج.");
    }
  }

  return <Sheet open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <SheetContent side="bottom" dir="rtl" className="mx-auto flex max-h-[92dvh] w-full max-w-2xl flex-col rounded-t-2xl p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]" onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onPointerDownOutside={event => { if (busy) event.preventDefault(); }}>
      <SheetHeader className="px-7 text-right sm:text-right">
        <SheetTitle>{mode === "treatment" ? "العلاجات الخاصة" : "صرف في صيدلية أخرى"}</SheetTitle>
        <SheetDescription>{patientName} · {mode === "treatment" ? "علاجات إضافية أو بديلة" : "تسجيل صرف كامل دون تحديد الأصناف"}</SheetDescription>
      </SheetHeader>
      <div className="mt-4 min-h-0 space-y-3 overflow-y-auto overscroll-contain">
        {care.isLoading && <p className="py-6 text-center text-sm text-muted-foreground">جار تحميل بيانات المتابعة...</p>}
        {(care.isError || (care.data && !available)) && <div role="alert" className="space-y-2 rounded-lg border p-3 text-sm">
          <p>تعذر تحميل بيانات المتابعة. لا يمكن الحفظ قبل توفر البيانات.</p>
          <Button variant="outline" onClick={() => care.refetch()}>إعادة تحميل البيانات</Button>
        </div>}
        {available && !draft && !removal && <>
          {allowed && <Button variant="outline" className="w-full" onClick={add}><Plus className="ml-2 h-4 w-4" />{mode === "treatment" ? "إضافة علاج" : "تسجيل صرف خارجي"}</Button>}
          {mode === "treatment" ? <>
            {!treatments.length && <p className="py-6 text-center text-sm text-muted-foreground">لا توجد علاجات خاصة مسجلة</p>}
            {treatments.map(t => <article key={t.id} className="space-y-2 rounded-xl border bg-primary/5 p-3">
              <div className="flex items-start justify-between gap-2"><h3 className="min-w-0 break-words font-semibold"><Pill className="ml-1 inline h-4 w-4 text-primary" />{t.medicine_name}</h3><Badge variant="secondary" className="shrink-0">{t.treatment_type === "alternative" ? "بديل" : "إضافي"}</Badge></div>
              {(t.strength || t.manufacturer) && <p className="break-words text-sm text-muted-foreground">{[t.strength, t.manufacturer].filter(Boolean).join(" · ")}</p>}
              {t.treatment_type === "alternative" && <p className="break-words text-sm">بديل عن: {t.alternative_for}</p>}
              {t.notes && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{t.notes}</p>}
              {allowed && <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => editTreatment(t)}><Pencil className="ml-1 h-3.5 w-3.5" />تعديل العلاج</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => { setError(""); setRemoval({ id: t.id, version: t.version, label: t.medicine_name }); }}><Trash2 className="ml-1 h-3.5 w-3.5" />حذف العلاج</Button></div>}
            </article>)}
          </> : <>
            <div className="rounded-lg bg-muted p-3 text-sm">موعد الاستحقاق الحالي: <strong dir="ltr">{tracks?.[0]?.next_due_date ?? "لا يوجد موعد مسجل"}</strong></div>
            {!events.length && <p className="py-6 text-center text-sm text-muted-foreground">لا يوجد صرف خارجي مسجل</p>}
            {[...events].sort((a, b) => b.dispensing_date.localeCompare(a.dispensing_date)).map(e => <article key={e.id} className="space-y-2 rounded-xl border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2"><strong><Building2 className="ml-1 inline h-4 w-4 text-primary" />{e.pharmacy_name || "صيدلية أخرى"}</strong><Badge variant={e.is_cancelled ? "outline" : "secondary"}>{e.is_cancelled ? "صرف خارجي ملغى" : "صرف خارجي كامل"}</Badge></div>
              <p className="text-sm">تاريخ الصرف: <span dir="ltr">{e.dispensing_date}</span></p>
              {e.notes && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{e.notes}</p>}
              {allowed && !e.is_cancelled && <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => { setError(""); setDraft(eventDraft(e)); }}><Pencil className="ml-1 h-3.5 w-3.5" />تعديل الصرف الخارجي</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={() => { setError(""); setRemoval({ id: e.id, version: e.version!, label: e.dispensing_date }); }}>إلغاء الصرف الخارجي</Button></div>}
            </article>)}
          </>}
        </>}
        {available && draft && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save("save"); }}>
          <h3 className="font-semibold">{draft.version === 0 ? "إضافة سجل" : "تعديل السجل"}</h3>
          {mode === "treatment" ? <>
            <Field name="medicine_name" label="اسم الدواء" values={draft.values} change={change} required maxLength={300} busy={busy} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field name="strength" label="التركيز" values={draft.values} change={change} maxLength={150} busy={busy} /><Field name="manufacturer" label="الشركة المصنعة" values={draft.values} change={change} maxLength={300} busy={busy} /></div>
            <div className="space-y-1.5"><Label htmlFor="care-treatment-type">النوع</Label><select id="care-treatment-type" value={draft.values["treatment_type"]} disabled={busy} onChange={e => change("treatment_type", e.target.value)} className="h-11 w-full rounded-md border bg-background px-3 text-sm"><option value="additional">إضافي</option><option value="alternative">بديل</option></select></div>
            {draft.values["treatment_type"] === "alternative" && <Field name="alternative_for" label="العلاج المستبدل" values={draft.values} change={change} required maxLength={300} busy={busy} />}
          </> : <>
            <p className="rounded-lg bg-primary/5 p-3 text-sm">صرف كامل فقط. سيُعرض الاستحقاق المحدث بعد الحفظ وفق منطق المتابعة الحالي.</p>
            <Field name="dispensing_date" label="تاريخ الصرف" type="date" max={libyaToday()} values={draft.values} change={change} required busy={busy} />
            <Field name="pharmacy_name" label="اسم الصيدلية (اختياري)" values={draft.values} change={change} maxLength={300} busy={busy} />
          </>}
          <div className="space-y-1.5"><Label htmlFor="care-notes">الملاحظات (اختياري)</Label><Textarea id="care-notes" value={draft.values["notes"] ?? ""} disabled={busy} maxLength={2000} onChange={e => change("notes", e.target.value)} /></div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2 pb-2"><Button type="submit" disabled={busy || !allowed}>{busy ? "جار الحفظ..." : "حفظ"}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>رجوع للقائمة</Button>{error && <Button type="button" variant="ghost" disabled={busy} onClick={() => care.refetch()}>إعادة تحميل البيانات</Button>}</div>
        </form>}
        {available && removal && <div className="space-y-3 rounded-xl border border-destructive/30 p-3">
          <h3 className="font-semibold">{mode === "treatment" ? "حذف العلاج؟" : "إلغاء الصرف الخارجي؟"}</h3><p className="break-words text-sm">{removal.label}</p>
          <p className="text-sm text-muted-foreground">{mode === "treatment" ? "سيُزال العلاج من القائمة وتُحدّث بطاقة المستفيد." : "سيبقى التسجيل محفوظًا كملغى، ويُحدّث الاستحقاق وفق السجلات المتبقية."}</p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex gap-2"><Button variant="destructive" disabled={busy || !allowed} onClick={() => void save("remove")}>{busy ? "جار الحفظ..." : mode === "treatment" ? "تأكيد حذف العلاج" : "تأكيد إلغاء الصرف"}</Button><Button variant="outline" disabled={busy} onClick={() => { setRemoval(null); setError(""); }}>تراجع</Button></div>
        </div>}
      </div>
    </SheetContent>
  </Sheet>;
}

function eventDraft(event: ExternalEvent): Draft {
  return { id: event.id, version: event.version!, values: { dispensing_date: event.dispensing_date.slice(0, 10), pharmacy_name: event.pharmacy_name ?? "", notes: event.notes ?? "" } };
}
function Field({ name, label, values, change, busy, ...props }: {
  name: string; label: string; values: Record<string, string>; change: (name: string, value: string) => void;
  busy: boolean; required?: boolean; maxLength?: number; type?: string; max?: string;
}) {
  return <div className="space-y-1.5"><Label htmlFor={`care-${name}`}>{label}</Label><Input id={`care-${name}`} value={values[name] ?? ""} onChange={e => change(name, e.target.value)} disabled={busy} {...props} /></div>;
}
