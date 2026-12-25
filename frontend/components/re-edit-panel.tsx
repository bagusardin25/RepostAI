"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { reEditClip, type ClipPackage, type SkillDetail } from "@frontend/lib/api";
import {
  buildReEditRequest,
  choicesFromPreset,
  clampZoom,
  NOTHING_TO_CHANGE,
  ZOOM_MAX,
  ZOOM_MIN,
  type ReEditChoices,
} from "@frontend/lib/skills";
import { loadSkillDetail, useSkillList } from "@frontend/lib/use-skills";

const CAPTION_EFFECTS = [
  { value: "karaoke", label: "Karaoke (word by word)" },
  { value: "pop", label: "Pop-in words" },
  { value: "fill", label: "Fill sweep" },
  { value: "line", label: "Plain lines" },
];

const HOOK_MAX = 120;
const INSTRUCTIONS_MAX = 500;

/**
 * Re-edit one clip: another skill, quick tweaks over that skill's own settings, a new title, and (with
 * Claude) free-text instructions. Only `skillId` switches the skill: instructions cannot.
 */
export function ReEditPanel({
  clip,
  claudeConfigured,
  approvalMode,
  busy,
  onStarted,
}: {
  clip: ClipPackage;
  claudeConfigured: boolean;
  /** The pack waits for storyboard approval: a re-edit makes a new storyboard, not a video. */
  approvalMode: boolean;
  busy: boolean;
  onStarted: (clip: ClipPackage) => void;
}) {
  const ids = {
    skill: useId(),
    effect: useId(),
    zoom: useId(),
    zoomScale: useId(),
    grade: useId(),
    music: useId(),
    sfx: useId(),
    hook: useId(),
    instructions: useId(),
    warning: useId(),
  };
  const list = useSkillList();
  const initialSkill = clip.skillId ?? list?.defaultSkillId ?? "clean-default";
  const titleCard = clip.titleCard ?? clip.displayHook;
  const [skillId, setSkillId] = useState(initialSkill);
  const [detail, setDetail] = useState<SkillDetail | null | undefined>(undefined);
  const [choices, setChoices] = useState<ReEditChoices>(() => choicesFromPreset(initialSkill, null, titleCard));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A clip that never had a skill gets the default one once the list arrives.
  useEffect(() => {
    if (!clip.skillId && list?.defaultSkillId) setSkillId((current) => current || list.defaultSkillId);
  }, [clip.skillId, list?.defaultSkillId]);

  // Each skill brings its own settings: the controls restart from them, the typed title and instructions stay.
  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    void loadSkillDetail(skillId).then((next) => {
      if (cancelled) return;
      setDetail(next);
      setChoices((current) => ({
        ...choicesFromPreset(skillId, next?.preset, current.hook),
        instructions: current.instructions,
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [skillId]);

  // After a finished re-edit the burned title is the new one.
  useEffect(() => {
    setChoices((current) => ({ ...current, hook: clip.titleCard ?? clip.displayHook }));
  }, [clip.titleCard, clip.displayHook]);

  const preset = detail?.preset;
  const grades: string[] = Array.isArray(preset?.grade?.allowedPresets) ? preset.grade.allowedPresets : [];
  const hasMusic = Boolean(preset?.audio?.music?.sound);
  const update = (patch: Partial<ReEditChoices>) => {
    setChoices((current) => ({ ...current, ...patch }));
    setError(null);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const request = buildReEditRequest(
      { ...choices, skillId },
      { currentSkillId: clip.skillId, preset, titleCard: titleCard ?? "", claudeConfigured },
    );
    if (Object.keys(request).length === 0) {
      setError(NOTHING_TO_CHANGE);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const { clip: next } = await reEditClip(clip.id, request);
      onStarted(next);
      setChoices((current) => ({ ...current, instructions: "" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "The re-edit could not start");
    } finally {
      setSending(false);
    }
  }

  const disabled = busy || sending;

  return (
    <form onSubmit={submit} className="space-y-3 pt-1" noValidate aria-describedby={ids.warning}>
      <div className="space-y-1">
        <label htmlFor={ids.skill} className="text-xs font-medium text-[var(--fg)]">
          Skill
        </label>
        <select
          id={ids.skill}
          className="field h-9 min-h-9 text-xs"
          value={skillId}
          disabled={disabled || !list}
          onChange={(event) => {
            setSkillId(event.target.value);
            setError(null);
          }}
        >
          {(list?.skills ?? []).length === 0 ? <option value={skillId}>{clip.skillName ?? skillId}</option> : null}
          {(list?.skills ?? []).map((skill) => (
            <option key={skill.id} value={skill.id}>
              {skill.name}
              {skill.id === clip.skillId ? " (current)" : ""}
            </option>
          ))}
        </select>
        <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
          {detail?.description ?? (detail === undefined ? "Loading the skill…" : "This skill could not be loaded.")}
        </p>
      </div>

      <fieldset className="space-y-3" disabled={disabled || !preset}>
        <legend className="text-xs font-medium text-[var(--fg)] mb-1.5">Quick tweaks</legend>
        <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed -mt-1">
          They start from the skill&apos;s own settings; only what you change is sent.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={ids.effect} className="text-[11px] text-[var(--fg-muted)]">
              Caption effect
            </label>
            <select
              id={ids.effect}
              className="field h-9 min-h-9 text-xs"
              value={choices.captionEffect}
              onChange={(event) => update({ captionEffect: event.target.value })}
            >
              {CAPTION_EFFECTS.map((effect) => (
                <option key={effect.value} value={effect.value}>
                  {effect.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.grade} className="text-[11px] text-[var(--fg-muted)]">
              Grade
            </label>
            <select
              id={ids.grade}
              className="field h-9 min-h-9 text-xs"
              value={choices.gradePreset}
              onChange={(event) => update({ gradePreset: event.target.value })}
            >
              {(grades.length ? grades : [choices.gradePreset]).map((grade) => (
                <option key={grade} value={grade}>
                  {grade.charAt(0).toUpperCase() + grade.slice(1)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={ids.zoom} className="inline-flex min-h-6 items-center gap-2 text-xs text-[var(--fg)]">
              <input
                id={ids.zoom}
                type="checkbox"
                className="h-4 w-4 accent-[var(--btn-primary-bg)]"
                checked={choices.zoomEnabled}
                onChange={(event) => update({ zoomEnabled: event.target.checked })}
              />
              Zooms
            </label>
            <output htmlFor={ids.zoomScale} className="timecode text-[11px] text-[var(--fg-muted)]">
              {choices.zoomEnabled ? `${choices.zoomScale.toFixed(2)}×` : "off"}
            </output>
          </div>
          <label htmlFor={ids.zoomScale} className="sr-only">
            Zoom strength
          </label>
          <input
            id={ids.zoomScale}
            type="range"
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={0.01}
            value={choices.zoomScale}
            disabled={!choices.zoomEnabled || disabled || !preset}
            onChange={(event) => update({ zoomScale: clampZoom(Number(event.target.value)) })}
            className="w-full accent-[var(--btn-primary-bg)]"
            aria-valuetext={`${choices.zoomScale.toFixed(2)} times`}
          />
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {hasMusic ? (
            <label htmlFor={ids.music} className="inline-flex min-h-6 items-center gap-2 text-xs text-[var(--fg)]">
              <input
                id={ids.music}
                type="checkbox"
                className="h-4 w-4 accent-[var(--btn-primary-bg)]"
                checked={choices.musicEnabled}
                onChange={(event) => update({ musicEnabled: event.target.checked })}
              />
              Music bed
            </label>
          ) : null}
          <label htmlFor={ids.sfx} className="inline-flex min-h-6 items-center gap-2 text-xs text-[var(--fg)]">
            <input
              id={ids.sfx}
              type="checkbox"
              className="h-4 w-4 accent-[var(--btn-primary-bg)]"
              checked={choices.sfxEnabled}
              onChange={(event) => update({ sfxEnabled: event.target.checked })}
            />
            Sound effects
          </label>
        </div>
      </fieldset>

      <div className="space-y-1">
        <label htmlFor={ids.hook} className="text-xs font-medium text-[var(--fg)]">
          Title in the video
        </label>
        <input
          id={ids.hook}
          className="field h-9 min-h-9 text-xs"
          value={choices.hook}
          maxLength={HOOK_MAX}
          disabled={disabled}
          onChange={(event) => update({ hook: event.target.value })}
        />
      </div>

      {claudeConfigured ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor={ids.instructions} className="text-xs font-medium text-[var(--fg)]">
              Instructions for the Director
            </label>
            <span className="timecode text-[11px] text-[var(--fg-muted)]">
              {choices.instructions.length}/{INSTRUCTIONS_MAX}
            </span>
          </div>
          <textarea
            id={ids.instructions}
            className="field text-xs leading-relaxed"
            rows={2}
            maxLength={INSTRUCTIONS_MAX}
            value={choices.instructions}
            disabled={disabled}
            onChange={(event) => update({ instructions: event.target.value })}
            placeholder="Cut the first sentence, zoom on the number"
          />
          <p className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
            To change the skill, use the Skill menu above; instructions cannot switch it.
          </p>
        </div>
      ) : null}

      <p id={ids.warning} className="text-[11px] text-[var(--fg-muted)] leading-relaxed">
        {approvalMode
          ? "Makes a new storyboard for this clip. The clip goes back to review."
          : "Renders a new version of this clip; the current one stays playable until it is done. The clip goes back to review."}
      </p>

      {error ? (
        <p className="text-xs text-bad" role="alert">
          {error}
        </p>
      ) : null}

      <button type="submit" className="btn btn-ghost btn-xs w-full" disabled={disabled}>
        {sending ? "Starting…" : busy ? "Re-editing…" : approvalMode ? "Make a new storyboard" : "Re-edit this clip"}
      </button>
    </form>
  );
}
