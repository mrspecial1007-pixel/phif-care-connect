import { PatientProfileLink } from "./DashboardNavigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Phone, Share2, AlertTriangle, CheckCircle2, Clock, Star, ClipboardList } from "lucide-react";
import { useState, type MouseEvent } from "react";
import type { PatientStatusRow } from "@/lib/queries";
import { PhoneSheet } from "./PhoneSheet";
import { DispenseDialog, RemainingConfirmDialog } from "./DispenseFlow";
import { useSession } from "@/lib/queries";
import { useServerFn } from "@tanstack/react-start";
import { upsertPatient } from "@/lib/dispensing.functions";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { daysUntilDate } from "@/lib/date";
import type { PhifPreparationSummary } from "@/lib/phif-preparation.helpers";
import { PatientCareSheet } from "./PatientCareSheet";
import { statusMeta } from "@/lib/patient-status-display";

const TIRYAQ_PHARMACY_NAME = "صيدلية الترياق الشافي";

function trackRemainingDays(track: {
  next_due_date?: string | null;
  remaining_days?: number | null;
}): number | null {
  // Always prefer local recalculation to avoid server/client sync issues on "Today"
  return daysUntilDate(track.next_due_date);
}

export { statusMeta } from "@/lib/patient-status-display";

function borderTone(key: string) {
  switch (key) {
    case "overdue": return "border-r-destructive";
    case "due": return "border-r-warning";
    case "partial": return "border-r-info";
    case "review": return "border-r-warning";
    case "waiting": return "border-r-success";
    case "suspended": return "border-r-slate-300";
    case "archived": return "border-r-slate-500";
    case "old_follow_up": return "border-r-slate-400";
    default: return "border-r-border";
  }
}

export function PatientCard({ row, preparation }: { row: PatientStatusRow; preparation?: PhifPreparationSummary }) {
  const meta = statusMeta(row);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [dispOpen, setDispOpen] = useState(false);
  const [remOpen, setRemOpen] = useState(false);
  const [careOpen, setCareOpen] = useState(false);
  const { data: session } = useSession();
  const isPartial = row.current_cycle_status === "Partial";
  const isTiryaq = session?.pharmacy?.name === TIRYAQ_PHARMACY_NAME;
  const qc = useQueryClient();
  const updatePatient = useServerFn(upsertPatient);
  const [favBusy, setFavBusy] = useState(false);

  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const toggleFavorite = async (e: MouseEvent) => {
    stop(e);
    if (favBusy) return;
    setFavBusy(true);
    try {
      const res = await updatePatient({
        data: {
          id: row.patient_id,
          patient_name: row.patient_name,
          is_favorite: !row.is_favorite,
        },
      });
      if (res.ok) {
        toast.success(row.is_favorite ? "تمت إزالة المستفيد من المفضلة" : "تمت إضافة المستفيد إلى المفضلة");
        qc.invalidateQueries({ queryKey: ["patient_status"] });
        qc.invalidateQueries({ queryKey: ["patient", row.patient_id] });
      }
    } catch (err) {
      toast.error("حدث خطأ ما");
    } finally {
      setFavBusy(false);
    }
  };

  const displayTracks = preparation ? preparation.dueDates.map((due) => ({
    next_due_date: due.date, source: "phif", phif_item_count: due.itemCount,
  })) : (row.tracks ?? []);
  const visibleTracks = displayTracks
    .map((track) => ({ track, days: trackRemainingDays(track) }))
    .filter((t) => t.days !== null) as { track: { source?: string; phif_item_count?: number; next_due_date?: string | null }; days: number }[];

  const daysNode = row.is_follow_up_suspended ? null : visibleTracks.length > 0 ? (
    <div className="space-y-0.5">
      {visibleTracks.slice(0, 3).map(({ track, days }, i) => {
        let colorClass = "text-emerald-700 dark:text-emerald-400"; // Default green/turquoise
        let fontClass = "font-extrabold text-xs sm:text-sm";
        
        if (days < 0) {
          colorClass = "text-red-700 dark:text-red-500";
          fontClass = "font-extrabold text-xs sm:text-sm";
        } else if (days === 0) {
          colorClass = "text-green-800 dark:text-green-600";
          fontClass = "font-extrabold text-xs sm:text-sm";
        }

        return (
          <div key={i} className={`flex items-center gap-1.5 ${colorClass} ${fontClass}`}>
            <Clock className="h-4 w-4 shrink-0" />
            <span>
              {days === 0 ? "مستحق اليوم" : 
               days < 0 ? `متأخر ${Math.abs(days)} ${Math.abs(days) === 1 ? "يوم" : "أيام"}` :
               `متبقي ${days} ${days === 1 ? "يوم" : "يومًا"}`}
              {track.source?.includes("phif") && track.phif_item_count ? ` · PHIF (${track.phif_item_count})` : ""}
              {preparation && track.next_due_date ? ` · ${track.next_due_date.split("-").reverse().join("/")}` : ""}
            </span>
          </div>
        );
      })}
      {visibleTracks.length > 3 && (
        <div className="text-[11px] text-muted-foreground font-medium pr-6">
          + مواعيد إضافية
        </div>
      )}
    </div>
  ) : (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      <span>لا يوجد موعد استحقاق</span>
    </div>
  );

  return (
    <>
      <Card className={`p-2.5 border-r-4 hover:shadow-md transition ${borderTone(meta.key)} w-full min-w-0 box-border ${row.is_archived ? "opacity-70 bg-muted/40" : ""} ${!row.is_archived && (row.special_treatments_count ?? 0) > 0 ? "bg-special-treatment-muted ring-1 ring-special-treatment/30" : ""}`}>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2">
        <PatientProfileLink patientId={row.patient_id} className="block w-full min-w-0">
          <div className="w-full min-w-0">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <div className="font-semibold text-sm sm:text-base leading-snug break-words min-w-0">{row.patient_name}</div>
                <button
                  onClick={toggleFavorite}
                  className="p-1 -m-1 text-amber-500 hover:scale-110 transition-transform"
                >
                  {row.is_favorite ? (
                    <Star className="h-4 w-4 fill-current" />
                  ) : (
                    <Star className="h-4 w-4" />
                  )}
                </button>
                {row.is_shared && (
                  <Badge variant="outline" className="text-[10px]">
                    <Share2 className="h-3 w-3 ml-1" /> مشترك
                  </Badge>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 min-w-0">
                {row.insurance_card_number && <span dir="ltr">بطاقة: {row.insurance_card_number}</span>}
                {row.national_id && <span dir="ltr">وطني: {row.national_id}</span>}
              </div>
              {row.phone && (
                <button
                  onClick={(e) => { stop(e); setPhoneOpen(true); }}
                  className="inline-flex items-center gap-1 mt-1 text-cyan-700 dark:text-cyan-400 font-semibold text-xs sm:text-sm hover:underline"
                  dir="ltr"
                  aria-label="اتصال بالمستفيد"
                >
                  <Phone className="h-3.5 w-3.5" />
                  {row.phone}
                </button>
              )}
              {preparation && <Badge variant="outline" className="mt-1 border-cyan-300 text-cyan-800 dark:text-cyan-300">
                <ClipboardList className="ml-1 h-3.5 w-3.5" />للتجهيز: {preparation.itemCount} صنف
              </Badge>}
            </div>
          </div>
        </PatientProfileLink>
            <div className="flex flex-col gap-1 items-end shrink-0">
              <Badge className={`${meta.color} border-0 text-[10px] px-2 py-0.5`}>{meta.label}</Badge>
              {isPartial && (
                <Badge variant="outline" className="text-[10px] border-info text-info">
                  صرف جزئي
                </Badge>
              )}
              {(row.special_treatments_count ?? 0) > 0 && <Button variant="outline" size="sm" className="mt-auto h-auto min-h-8 max-w-[120px] whitespace-normal px-2 py-1 text-[10px] sm:text-xs border-special-treatment/40 text-special-treatment hover:bg-special-treatment/10" onClick={e => { stop(e); setCareOpen(true); }}>العلاجات الخاصة ({row.special_treatments_count})</Button>}
            </div>
          </div>

        <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <PatientProfileLink patientId={row.patient_id} className="block min-w-0">{daysNode}</PatientProfileLink>
          {isTiryaq ? (
            <Button className="h-8 px-2 text-[11px] sm:text-xs" variant="outline" asChild>
              <PatientProfileLink patientId={row.patient_id}><Clock className="h-3.5 w-3.5 ml-1" /> عرض سجل الصرف</PatientProfileLink>
            </Button>
          ) : isPartial ? (
            <Button
              className="h-8 px-2 text-[11px] sm:text-xs bg-info text-info-foreground hover:bg-info/90"
              onClick={(e: MouseEvent) => { stop(e); setRemOpen(true); }}
            >
              <Clock className="h-3.5 w-3.5 ml-1" /> صرف متبقي
            </Button>
          ) : (
            <Button
              className="h-8 px-2 text-[11px] sm:text-xs"
              onClick={(e: MouseEvent) => { stop(e); setDispOpen(true); }}
            >
              <CheckCircle2 className="h-3.5 w-3.5 ml-1" /> تم الصرف
            </Button>
          )}
        </div>
      </Card>
      {careOpen && <PatientCareSheet patientId={row.patient_id} patientName={row.patient_name} mode="treatment" onClose={() => setCareOpen(false)} />}

      <PhoneSheet 
        open={phoneOpen} 
        onOpenChange={setPhoneOpen} 
        patient={{ ...row, patient_id: row.patient_id, patient_name: row.patient_name, phone: row.phone! }} 
        pharmacy={session?.unlocked ? { 
          id: session.pharmacy.id, 
          name: session.pharmacy.name, 
          address: (session.pharmacy as any).address 
        } : undefined}
      />
      <DispenseDialog
        open={dispOpen}
        onOpenChange={setDispOpen}
        patientId={row.patient_id}
        patientName={row.patient_name}
        cardNumber={row.insurance_card_number}
      />
      <RemainingConfirmDialog
        open={remOpen}
        onOpenChange={setRemOpen}
        patientId={row.patient_id}
      />
    </>
  );
}
