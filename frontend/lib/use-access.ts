"use client";

import { useEffect, useState } from "react";
import { ACCESS_EVENT, getOwnerKey } from "@frontend/lib/access";
import { getAccess } from "@frontend/lib/api";

export type Access = {
  /** This browser holds a valid operator key (or the server runs locally without one). */
  operator: boolean;
  /** The server has OPERATOR_KEY set. */
  keyRequired: boolean;
  /** The first answer from the API has arrived. */
  checked: boolean;
};

// One check per page load, shared by every component, and redone when a key changes.
let pending: Promise<Access> | null = null;

function check(): Promise<Access> {
  pending ??= getAccess()
    .then((result) => ({ operator: result.operator, keyRequired: result.operatorKeyRequired, checked: true }))
    .catch(() => ({ operator: false, keyRequired: true, checked: true }));
  return pending;
}

export function useAccess() {
  const [access, setAccess] = useState<Access>({ operator: false, keyRequired: true, checked: false });
  const [, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void check().then((next) => {
        if (!cancelled) setAccess(next);
      });
    };
    const onChange = () => {
      pending = null;
      setVersion((version) => version + 1);
      load();
    };
    load();
    window.addEventListener(ACCESS_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      cancelled = true;
      window.removeEventListener(ACCESS_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, []);

  return {
    ...access,
    /**
     * The API decides; this only hides a Delete button that would be refused. Preview test
     * packs stay deletable so the TestSprite suite can clean up after itself.
     */
    canDelete: (job: { id: string; sandbox?: boolean }) =>
      access.operator || Boolean(getOwnerKey(job.id)) || Boolean(job.sandbox),
  };
}
