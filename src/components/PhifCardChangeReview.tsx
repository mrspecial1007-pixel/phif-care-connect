import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { dismissPhifCardChange, type CardChangeReview } from "@/lib/phif-card-change.functions";
import { linkPhifInvoicesToPatient } from "@/lib/phif-invoices.functions";
import { cardChangeConfirmation } from "@/lib/phif-card-change.helpers";

export async function invalidateCardChange(qc: ReturnType<typeof useQueryClient>) {
  await qc.invalidateQueries({ predicate: query => {
    const key = String(query.queryKey[0]);
    return key.startsWith("patient") || key.startsWith("phif_") || key.includes("dashboard") || key === "items_analytics";
  } });
}

export function PhifCardChangeReview({ reviews, onChange }: { reviews: CardChangeReview[]; onChange: (rows: CardChangeReview[]) => void }) {
  const approve = useServerFn(linkPhifInvoicesToPatient);
  const dismiss = useServerFn(dismissPhifCardChange);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const review = reviews[0];
  if (!review) return null;
  async function decide(decision: "approved" | "rejected" | "deferred") {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (decision === "approved") {
        const result = await approve({ data: { patient_id: review.patient_id, insurance_card_number: review.card_number,
          confirm_card_mismatch: true, fingerprint: review.fingerprint } });
        if (!result.ok) throw new Error("تغير الاقتراح؛ أعد فتح المراجعة");
        await invalidateCardChange(qc);
      } else await dismiss({ data: { card: review.card_number, fingerprint: review.fingerprint, decision } });
      onChange(reviews.slice(1));
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ القرار"); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) void decide("deferred"); }}>
    <DialogContent dir="rtl" className="max-h-[90dvh] overflow-auto">
      <DialogHeader><DialogTitle>مراجعة تغيير بطاقة التأمين</DialogTitle>
        <DialogDescription>{cardChangeConfirmation}</DialogDescription></DialogHeader>
      <dl className="grid grid-cols-2 gap-3 text-sm break-words">
        <dt>المستفيد في السجل</dt><dd>{review.snapshot.patient.patient_name}</dd>
        <dt>الاسم في الفاتورة</dt><dd>{review.snapshot.invoices[0]?.beneficiary_name}</dd>
        <dt>البطاقة الحالية</dt><dd dir="ltr">{review.snapshot.patient.insurance_card_number}</dd>
        <dt>البطاقة الجديدة</dt><dd dir="ltr">{review.card_number}</dd>
        <dt>الفواتير المعلقة</dt><dd>{review.snapshot.invoices.length}</dd>
      </dl>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-col gap-2">
        <Button disabled={busy} onClick={() => void decide("approved")}>نعم، نفس المستفيد</Button>
        <Button variant="outline" disabled={busy} onClick={() => void decide("rejected")}>ليس نفس المستفيد</Button>
        <Button variant="ghost" disabled={busy} onClick={() => void decide("deferred")}>لاحقًا</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
