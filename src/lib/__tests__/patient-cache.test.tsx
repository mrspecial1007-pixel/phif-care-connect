// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver, focusManager } from "@tanstack/react-query";
import { bindPatientSessionCache, patientListCacheOptions, patientSessionScope, watchPatientCalendar } from "../patient-cache.helpers";
import { refreshDispensingTracks } from "../dispensing-readiness.helpers";

const session = (pharmacy = "a", role = "admin") => ({ unlocked: true, pharmacy: { id: pharmacy }, user: { id: "u", role, permissions: { dispensing_write: role === "admin" } } });
const clients: QueryClient[] = [];
function client() { const c = new QueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(c); c.mount(); return c; }
afterEach(() => { for (const c of clients.splice(0)) { c.unmount(); c.clear(); } focusManager.setFocused(undefined); vi.useRealTimers(); });

describe("patient query freshness and isolation", () => {
  it("reuses a fresh list on navigation/focus, but refreshes stale remote data", async () => {
    const c = client(), read = vi.fn(async () => ["complete"]);
    const options = { ...patientListCacheOptions, queryKey: ["patient_status", patientSessionScope(session())], queryFn: read };
    const first = new QueryObserver(c, options), stop = first.subscribe(() => {});
    await vi.waitFor(() => expect(first.getCurrentResult().isSuccess).toBe(true)); stop();
    const second = new QueryObserver(c, options), stop2 = second.subscribe(() => {});
    focusManager.setFocused(false); focusManager.setFocused(true);
    expect(second.getCurrentResult().data).toEqual(["complete"]);
    expect(read).toHaveBeenCalledTimes(1);
    c.setQueryData(options.queryKey, ["old"], { updatedAt: Date.now() - patientListCacheOptions.staleTime - 1 });
    focusManager.setFocused(false); focusManager.setFocused(true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2)); stop2();
  });
  it("refreshes on the bounded remote-device interval, not every minute", async () => {
    vi.useFakeTimers(); const c = client(), read = vi.fn(async () => []);
    const observer = new QueryObserver(c, { ...patientListCacheOptions, queryKey: ["patient_status", "a"], queryFn: read });
    const stop = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000); expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(240_000); expect(read).toHaveBeenCalledTimes(2); stop();
  });
  it("preserves prefix invalidation after saves, edits, cancellations and sync", async () => {
    const c = client(), read = vi.fn(async () => []);
    const q = new QueryObserver(c, { ...patientListCacheOptions, queryKey: ["patient_status", patientSessionScope(session())], queryFn: read });
    const stop = q.subscribe(() => {});
    await vi.waitFor(() => expect(q.getCurrentResult().isSuccess).toBe(true));
    for (let n = 2; n <= 7; n++) { await c.invalidateQueries({ queryKey: ["patient_status"] }); expect(read).toHaveBeenCalledTimes(n); }
    stop();
  });
  it("clears old patient caches on pharmacy, permissions, logout and session error", () => {
    const c = client(); c.setQueryData(["session"], session()); const stop = bindPatientSessionCache(c);
    for (const next of [session("b"), session("b", "employee"), { unlocked: false }, session()]) {
      c.setQueryData(["patient_status", "old"], ["private"]);
      c.setQueryData(["patient_due_tracks", "p", "old"], ["private"]);
      c.setQueryData(["patient_care", "a", "p"], { private: true });
      c.setQueryData(["session"], next);
      expect(c.getQueryCache().findAll({ predicate: q => String(q.queryKey[0]).startsWith("patient") })).toHaveLength(0);
    }
    c.setQueryData(["patient_status", "old"], ["private"]);
    c.getQueryCache().find({ queryKey: ["session"] })!.setState({ status: "error" });
    expect(c.getQueryData(["patient_status", "old"])).toBeUndefined(); stop();
  });
  it("does not restore in-flight old-session results", async () => {
    const c = client(); c.setQueryData(["session"], session()); const stop = bindPatientSessionCache(c);
    let resolve!: (data: string[]) => void;
    const result = c.fetchQuery({ queryKey: ["patient_status", "old"], queryFn: () => new Promise<string[]>(r => { resolve = r; }) }).catch(() => null);
    c.setQueryData(["session"], session("b")); resolve(["private"]); await result;
    expect(c.getQueryData(["patient_status", "old"])).toBeUndefined(); stop();
  });
  it("invalidates at Libya midnight and catches a sleeping-tab day change", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-14T21:59:59Z"));
    const c = client(), invalidate = vi.spyOn(c, "invalidateQueries"), stop = watchPatientCalendar(c);
    await vi.advanceTimersByTimeAsync(1000); expect(invalidate).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("focus")); expect(invalidate).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-12-16T09:00:00Z")); window.dispatchEvent(new Event("focus"));
    expect(invalidate).toHaveBeenCalledTimes(2); stop();
  });
});

describe("fresh pre-dispensing check", () => {
  const tracks = [{ id: "one", next_due_date: "2026-12-20", status: "Waiting" }];
  it("accepts the same tracks only after a fresh successful read", async () => {
    const read = vi.fn(async () => ({ isError: false, data: tracks }));
    await refreshDispensingTracks(tracks, read); expect(read).toHaveBeenCalledTimes(1);
  });
  it("blocks changed or missing data and read failures before any write", async () => {
    for (const result of [{ isError: true, data: tracks }, { isError: false, data: [] }, { isError: false, data: [{ ...tracks[0], next_due_date: "2026-12-28" }] }]) {
      await expect(refreshDispensingTracks(tracks, async () => result)).rejects.toThrow();
    }
    await expect(refreshDispensingTracks(undefined, async () => ({ isError: false, data: tracks }))).rejects.toThrow();
  });
});
