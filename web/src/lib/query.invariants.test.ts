import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { __testing, clearQueryCache, invalidateQuery, prefetchQuery, removeQuery, setQueryData } from "@/lib/query";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("query cache invariants", () => {
  afterEach(() => {
    clearQueryCache();
  });

  it("coalesces concurrent non-forced fetches onto a single in-flight request", async () => {
    const req = deferred<string>();
    let calls = 0;
    const loader = () => {
      calls += 1;
      return req.promise;
    };

    const a = __testing.runFetch("brands", loader, false, 15_000);
    const b = __testing.runFetch("brands", loader, false, 15_000);
    expect(calls).toBe(1);
    expect(a).toBe(b);

    req.resolve("ok");
    await a;
    expect(__testing.snapshot("brands")?.value).toBe("ok");
  });

  it("discards out-of-order late responses so older requests never overwrite newer data", async () => {
    const first = deferred<string>();
    const second = deferred<string>();

    const p1 = __testing.runFetch("brand:1", () => first.promise, true, 15_000);
    const p2 = __testing.runFetch("brand:1", () => second.promise, true, 15_000);

    second.resolve("fresh");
    await p2;
    expect(__testing.snapshot("brand:1")?.value).toBe("fresh");

    first.resolve("stale");
    await p1;
    expect(__testing.snapshot("brand:1")?.value).toBe("fresh");
  });

  it("preserves cached data on background revalidation error and flags 401 as signedOut", async () => {
    setQueryData("portal", [{ id: "c1" }]);
    await __testing.runFetch("portal", () => Promise.reject(new ApiError(401, "unauthorized")), true, 15_000);

    const snap = __testing.snapshot("portal");
    expect(snap?.value).toEqual([{ id: "c1" }]);
    expect(snap?.signedOut).toBe(true);
    expect(snap?.inflight).toBeUndefined();
    expect(snap?.error).toBeTruthy();
  });

  it("invalidates only keys matching the prefix and leaves unrelated keys fresh", async () => {
    let callsA = 0;
    let callsB = 0;
    await __testing.runFetch("prospects:a", async () => `a-${++callsA}`, false, 60_000);
    await __testing.runFetch("brands", async () => `b-${++callsB}`, false, 60_000);

    invalidateQuery("prospects:");

    await __testing.runFetch("prospects:a", async () => `a-${++callsA}`, false, 60_000);
    await __testing.runFetch("brands", async () => `b-${++callsB}`, false, 60_000);

    expect(callsA).toBe(2);
    expect(callsB).toBe(1);
  });

  it("bounds cache memory to MAX_ENTRIES via LRU eviction", () => {
    for (let i = 0; i < 100; i += 1) {
      setQueryData(`item:${i}`, i);
    }
    expect(__testing.size()).toBeLessThanOrEqual(64);
    expect(__testing.snapshot("item:99")?.value).toBe(99);
    expect(__testing.snapshot("item:0")).toBeUndefined();
  });

  it("purges every entry on clearQueryCache (sign-out isolation)", () => {
    setQueryData("brands", ["Wongi"]);
    prefetchQuery("spend", async () => ({ total: 0 }));
    clearQueryCache();
    expect(__testing.size()).toBe(0);
    expect(__testing.snapshot("brands")).toBeUndefined();
  });

  it("clears cached value on 404 and supports removeQuery with an exception key", async () => {
    setQueryData("prospect:a", { id: "a" });
    setQueryData("prospect:b", { id: "b" });
    removeQuery("prospect:", "prospect:a");
    expect(__testing.snapshot("prospect:a")?.value).toEqual({ id: "a" });
    expect(__testing.snapshot("prospect:b")).toBeUndefined();

    await __testing.runFetch("prospect:a", () => Promise.reject(new ApiError(404, "not found")), true, 15_000);
    expect(__testing.snapshot("prospect:a")?.value).toBeUndefined();
  });

  it("immediately revalidates actively subscribed entries on invalidateQuery", async () => {
    let calls = 0;
    await __testing.runFetch("attention", async () => ({ count: ++calls }), false, 60_000);
    const entry = __testing.snapshot("attention");
    const noop = () => {};
    entry?.listeners.add(noop);
    invalidateQuery("attention");
    await __testing.snapshot("attention")?.inflight;
    entry?.listeners.delete(noop);
    expect(calls).toBe(2);
    expect(__testing.snapshot("attention")?.value).toEqual({ count: 2 });
  });
});
