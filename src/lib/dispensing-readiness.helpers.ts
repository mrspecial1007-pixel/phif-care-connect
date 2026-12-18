type Track = { id: string; next_due_date: string | null; status: string };
const signature = (tracks: Track[]) => JSON.stringify(tracks.map(t => [t.id, t.next_due_date, t.status]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));

/** A fresh read is advisory; the existing transactional dispensing checks stay authoritative. */
export async function refreshDispensingTracks(previous: Track[] | undefined,
  refresh: () => Promise<{ data?: Track[]; isError: boolean }>) {
  const result = await refresh();
  if (result.isError || !result.data) throw new Error("تعذر التحقق من الاستحقاق الحالي. لم يُسجل الصرف.");
  if (!previous || signature(previous) !== signature(result.data)) {
    throw new Error("تغيرت بيانات الاستحقاق. راجع الموعد الحالي ثم أكد الصرف مجددًا.");
  }
}
