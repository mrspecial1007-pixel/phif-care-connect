import type { QueryClient } from "@tanstack/react-query";
import { itemsAnalyticsScope } from "./items-analytics-cache.helpers";
import { libyaToday } from "./patient-care.helpers";

export const patientListCacheOptions = {
  staleTime: 5 * 60_000,
  gcTime: 10 * 60_000,
  refetchInterval: 5 * 60_000,
  refetchIntervalInBackground: false,
  refetchOnMount: true,
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const;

export const patientSessionScope = itemsAnalyticsScope;
const isPatientQuery = (key: readonly unknown[]) => String(key[0]).startsWith("patient");

/** Existing prefix invalidations remain valid; discard old-session in-flight reads too. */
export function bindPatientSessionCache(client: QueryClient) {
  let scope = patientSessionScope(client.getQueryData(["session"]));
  return client.getQueryCache().subscribe(event => {
    if (event.type !== "updated" || event.query.queryKey[0] !== "session") return;
    const state = event.query.state;
    if (state.status !== "success" && state.status !== "error") return;
    const next = state.status === "success" ? patientSessionScope(state.data as any) : null;
    if (next === scope) return;
    scope = next;
    const filter = { predicate: (q: { queryKey: readonly unknown[] }) => isPatientQuery(q.queryKey) };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
  });
}

/** One timer per application, not per card. Focus catches suspended mobile timers. */
export function watchPatientCalendar(client: QueryClient) {
  let day = libyaToday();
  let timer: ReturnType<typeof setTimeout>;
  const check = () => {
    clearTimeout(timer);
    const next = libyaToday();
    if (next !== day) {
      day = next;
      void client.invalidateQueries({ predicate: q => isPatientQuery(q.queryKey) });
    }
    const midnight = Date.parse(`${next}T00:00:00+02:00`) + 86_400_000;
    timer = setTimeout(check, Math.max(1, midnight - Date.now()));
  };
  const visible = () => { if (document.visibilityState === "visible") check(); };
  check();
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", visible);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("focus", check);
    document.removeEventListener("visibilitychange", visible);
  };
}
