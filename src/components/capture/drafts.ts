"use client";

import { useCallback, useEffect, useState } from "react";

/** Persist unsaved text (typed notes, transcript edits) on the device so nothing is lost. */
const PREFIX = "scope:draft:";

function read(key: string): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export function clearDraft(key: string) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* storage unavailable (private mode) */
  }
}

/** useState backed by localStorage. Empty string removes the draft. */
export function useDraft(key: string, initial = "") {
  const [value, setValue] = useState(initial);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  useEffect(() => {
    // localStorage is client-only: load after hydration (and whenever the key changes).
    const saved = read(key);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValue(saved || initial);
    setLoadedKey(key);
  }, [key, initial]);

  useEffect(() => {
    if (loadedKey !== key) return;
    try {
      if (value && value !== initial) localStorage.setItem(PREFIX + key, value);
      else localStorage.removeItem(PREFIX + key);
    } catch {
      /* ignore quota/private mode */
    }
  }, [key, value, initial, loadedKey]);

  const clear = useCallback(() => {
    clearDraft(key);
    setValue(initial);
  }, [key, initial]);

  return [value, setValue, clear] as const;
}

export function hasDraft(key: string) {
  return typeof window !== "undefined" && !!read(key);
}
