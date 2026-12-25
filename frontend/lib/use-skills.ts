"use client";

import { useEffect, useState } from "react";
import { getSkill, listSkills, type SkillDetail, type SkillLoadError, type SkillSummary } from "@frontend/lib/api";

export type SkillList = { skills: SkillSummary[]; defaultSkillId: string; errors: SkillLoadError[] };

// The three clip cards and the desk share one list request; the Skills page refreshes it after a change.
let listPromise: Promise<SkillList | null> | null = null;
const details = new Map<string, Promise<SkillDetail | null>>();

export function loadSkillList(force = false): Promise<SkillList | null> {
  if (!listPromise || force) {
    listPromise = listSkills().catch(() => {
      listPromise = null;
      return null;
    });
  }
  return listPromise;
}

export function loadSkillDetail(id: string, force = false): Promise<SkillDetail | null> {
  if (!details.has(id) || force) {
    details.set(
      id,
      getSkill(id)
        .then((data) => data.skill)
        .catch(() => {
          details.delete(id);
          return null;
        }),
    );
  }
  return details.get(id)!;
}

/** Forget cached skills after a save or delete. */
export function invalidateSkills() {
  listPromise = null;
  details.clear();
}

/** The skill list: undefined while loading, null when it could not be loaded. */
export function useSkillList() {
  const [list, setList] = useState<SkillList | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    void loadSkillList().then((value) => {
      if (!cancelled) setList(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return list;
}
