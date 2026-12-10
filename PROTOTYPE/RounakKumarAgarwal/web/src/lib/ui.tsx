// Small shared pieces: async loading state, error banner, page header.
import { useCallback, useEffect, useState, type ReactNode } from "react";

/** Loads data on mount (and when `deps` change); `reload` fetches again. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(() => {
    setError(null);
    return run().then(setData, (e: Error) => setError(e.message));
  }, [run]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload };
}

export function ErrorAlert({ error }: { error: string | null }) {
  return error ? <div role="alert" className="alert alert-error text-sm">{error}</div> : null;
}

export function Loading() {
  return (
    <div className="py-16 grid place-items-center">
      <span className="loading loading-spinner" aria-label="Loading" />
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {subtitle && <p className="text-base-content/70 mt-1">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Runs an action, showing its error; returns true on success. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}
