import { createFileRoute } from "@tanstack/react-router";
import { Gate } from "@/components/AppShell";
import { usePatientStatusPages } from "@/lib/patient-list.queries";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { PatientCard } from "@/components/PatientCard";
import { Plus } from "lucide-react";
import { AddBeneficiaryDialog } from "@/components/AddBeneficiaryDialog";

export const Route = createFileRoute("/patients/")({
  component: () => (
    <Gate>
      <List />
    </Gate>
  ),
});

type Filter =
  | "active"
  | "all"
  | "favorite"
  | "overdue"
  | "old_follow_up"
  | "partial"
  | "shared"
  | "has_phone"
  | "no_phone"
  | "review"
  | "archived";

const CHIPS: { k: Filter; label: string }[] = [
  { k: "all", label: "الكل" },
  { k: "overdue", label: "متأخر" },
  { k: "partial", label: "صرف جزئي" },
  { k: "shared", label: "مشترك" },
  { k: "review", label: "يحتاج مراجعة" },
  { k: "archived", label: "المؤرشفون" },
];



function List() {

  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const pages = usePatientStatusPages("patients", q, filter);
  const { isLoading, error } = pages;
  const items = pages.data?.pages.flatMap(page => page.rows) ?? [];
  const total = pages.data?.pages[0]?.total ?? 0;
  const matched = pages.data?.pages[0]?.matched ?? 0;

  const [addOpen, setAddOpen] = useState(false);
  const shown = items.length;

  return (
    <div className="space-y-3 w-full min-w-0">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">المستفيدون</h1>
        <Button onClick={() => setAddOpen(true)} size="sm" className="gap-2">
          <Plus className="h-4 w-4" /> إضافة مستفيد
        </Button>
      </div>

      <div className="flex flex-wrap gap-2 mb-1 pb-1">
        {CHIPS.map((c) => (
          <Button
            key={c.k}
            variant={filter === c.k ? "default" : "outline"}
            size="sm"
            onClick={() => setFilter(c.k)}
            className="rounded-full px-4 gap-1.5 shrink-0"
          >
            {c.label}
          </Button>
        ))}
      </div>

      <Input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="ابحث بالاسم أو رقم البطاقة أو رقم الهاتف..."
        className="h-12 text-base"
      />

      {pages.data && (
        <div className="text-xs text-muted-foreground px-1">
          عرض {shown} من {matched} مستفيد
          {matched !== total && <span> (الإجمالي {total})</span>}
        </div>
      )}

      {error && <p role="alert" className="text-sm text-destructive">تعذر تحديث المستفيدين. <button onClick={() => void pages.refetch()}>إعادة المحاولة</button></p>}
      {isLoading ? (
        <div className="text-center py-10 text-muted-foreground">جاري التحميل…</div>
      ) : (
        <div className="grid gap-2 pb-10 w-full min-w-0">
          {items.map((r) => (
            <PatientCard key={r.patient_id} row={r} />
          ))}
          {!error && items.length === 0 && (
            <div className="text-center py-10 text-muted-foreground">لا نتائج</div>
          )}
          {pages.hasNextPage && (
            <Button
              variant="outline"
              className="mt-2"
              disabled={pages.isFetchingNextPage}
              onClick={() => void pages.fetchNextPage()}
            >
              عرض المزيد ({matched - shown} متبقٍ)
            </Button>
          )}
        </div>
      )}

      <AddBeneficiaryDialog open={addOpen} onOpenChange={setAddOpen} />
    </div>
  );
}
