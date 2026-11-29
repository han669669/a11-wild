import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, describeError } from "@/lib/api";

/** Loads one thing for a page with stale-request cancellation, refresh status, and session-expiry detection. */
export function useLoad<T>(load: () => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const id = ++seq.current;
    setRefreshing(true);
    try {
      const next = await load();
      if (id !== seq.current) return;
      setValue(next);
      setError(undefined);
      setSignedOut(false);
    } catch (cause) {
      if (id !== seq.current) return;
      setSignedOut(cause instanceof ApiError && cause.status === 401);
      setError(describeError(cause));
    } finally {
      if (id === seq.current) setRefreshing(false);
    }
  }, [load]);

  useEffect(() => {
    void reload();
    return () => {
      seq.current += 1;
    };
  }, [reload]);

  return { value, error, signedOut, refreshing, reload, setValue };
}
