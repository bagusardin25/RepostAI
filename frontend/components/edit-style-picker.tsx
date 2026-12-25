"use client";

import { useEffect, useId, useState } from "react";
import { readStoredEditStyle, storeEditStyle } from "@frontend/lib/skills";
import { claudeConfigured, useHealth } from "@frontend/lib/use-health";
import { useSkillList } from "@frontend/lib/use-skills";

/** The desk's edit style: "" is Auto (the Director picks per clip), otherwise a skill id. Remembered per browser. */
export function useEditStyle() {
  const list = useSkillList();
  const [value, setValue] = useState("");

  useEffect(() => {
    setValue(readStoredEditStyle());
  }, []);

  // A remembered skill that was deleted since falls back to Auto.
  useEffect(() => {
    if (!list || !value) return;
    if (!list.skills.some((skill) => skill.id === value)) setValue("");
  }, [list, value]);

  function choose(next: string) {
    setValue(next);
    storeEditStyle(next);
  }

  return { value, choose, list };
}

export function EditStylePicker({
  value,
  onChange,
  disabled = false,
  list,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  list: ReturnType<typeof useSkillList>;
}) {
  const id = useId();
  const health = useHealth();
  const noClaude = health !== undefined && !claudeConfigured(health);
  const selected = list?.skills.find((skill) => skill.id === value) ?? null;
  const fallback = list?.skills.find((skill) => skill.id === list.defaultSkillId) ?? null;

  const description = selected
    ? selected.description
    : list === null
      ? "The skills could not be loaded; Auto still works."
      : "The Director chooses a skill for each clip from what it sees and your style memory.";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <label htmlFor={id} className="shrink-0 text-sm font-semibold text-[var(--fg)]">
          Edit style
        </label>
        <select
          id={id}
          className="field min-h-11 text-[0.9375rem] sm:max-w-xs"
          value={value}
          disabled={disabled || list === undefined}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={`${id}-help`}
        >
          <option value="">Auto: the Director picks per clip</option>
          {(list?.skills ?? []).map((skill) => (
            <option key={skill.id} value={skill.id}>
              {skill.name}
              {skill.source === "user" ? " (yours)" : ""}
            </option>
          ))}
        </select>
      </div>
      <p id={`${id}-help`} className="text-[0.8125rem] leading-normal text-[var(--fg-muted)]">
        {description}
        {noClaude ? (
          <>
            {" "}
            <span className="text-[var(--fg)]">
              Claude is not configured, so clips will be edited by{" "}
              {selected ? "this skill" : (fallback?.name ?? "Clean minimal")} without AI.
            </span>
          </>
        ) : null}
      </p>
    </div>
  );
}
