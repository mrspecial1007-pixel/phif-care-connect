import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSession } from "./queries";
import { patientListCacheOptions, patientSessionScope } from "./patient-cache.helpers";
import {
  getDashboardPatientStats,
  getPatientStatusPage,
  type PatientPageInput,
} from "./patient-list.functions";

export function useDashboardPatientStats() {
  const session = useSession();
  const scope = session.isError ? null : patientSessionScope(session.data);
  return useQuery({
    ...patientListCacheOptions,
    queryKey: ["patient_status", scope, "stats"],
    enabled: !!scope,
    queryFn: () => getDashboardPatientStats(),
  });
}

export function usePatientStatusPages(
  view: "dashboard" | "patients",
  q: string,
  filter: string,
  enabled = true,
) {
  const session = useSession();
  const scope = session.isError ? null : patientSessionScope(session.data);
  const [search, setSearch] = useState(q.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);
  return useInfiniteQuery({
    ...patientListCacheOptions,
    queryKey: ["patient_status", scope, "pages", view, search, filter],
    enabled: enabled && !!scope,
    retry: false,
    initialPageParam: { offset: 0 } as { offset: number; version?: string },
    queryFn: ({ pageParam }) =>
      getPatientStatusPage({
        data: { view, q: search, filter: filter as PatientPageInput["filter"], ...pageParam },
      }),
    getNextPageParam: (last) => last.next ?? undefined,
  });
}
