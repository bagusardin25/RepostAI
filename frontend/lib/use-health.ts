"use client";

import { useEffect, useState } from "react";
import { getHealth, type Health } from "@frontend/lib/api";

// One request per page load is enough: several components read the same answer.
let cached: Promise<Health | null> | null = null;

export function loadHealth(force = false): Promise<Health | null> {
  if (!cached || force) {
    cached = getHealth().catch(() => {
      cached = null;
      return null;
    });
  }
  return cached;
}

/** The backend's health report: undefined while loading, null when the API could not be reached. */
export function useHealth() {
  const [health, setHealth] = useState<Health | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void loadHealth().then((value) => {
      if (!cancelled) setHealth(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return health;
}

/** True only when the backend says Claude is configured; unknown counts as not configured. */
export function claudeConfigured(health: Health | null | undefined) {
  return Boolean(health?.claude?.configured);
}
