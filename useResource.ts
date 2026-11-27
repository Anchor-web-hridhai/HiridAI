"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface Resource<T> {
  data: T | null;
  error: string | null;
  /** true until the first response (or error) arrives */
  loading: boolean;
  /** re-fetch, keeping the previous data on screen until the new response lands */
  reload: () => Promise<void>;
  setData: (next: T) => void;
}

/** Minimal data hook: loads on mount, `reload()` refreshes in place. Obeys the strict react-hooks lint rules. */
export function useResource<T>(loader: () => Promise<T>): Resource<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });
  const loaderRef = useRef(loader);
  useEffect(() => {
    loaderRef.current = loader;
  });

  const run = useCallback(async () => {
    try {
      const data = await loaderRef.current();
      setState({ data, error: null });
    } catch (e) {
      setState((s) => ({ data: s.data, error: e instanceof Error ? e.message : String(e) }));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    loaderRef
      .current()
      .then((data) => alive && setState({ data, error: null }))
      .catch((e) => alive && setState((s) => ({ data: s.data, error: e instanceof Error ? e.message : String(e) })));
    return () => {
      alive = false;
    };
  }, []);

  const setData = useCallback((next: T) => setState({ data: next, error: null }), []);
  return { data: state.data, error: state.error, loading: state.data === null && state.error === null, reload: run, setData };
}

/* coded by adhyayan kiran kumar */
