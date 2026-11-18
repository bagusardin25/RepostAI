"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { deleteSkill, saveSkill, type SkillDetail, type SkillLoadError, type SkillSummary } from "@frontend/lib/api";
import { duplicateInput, formFromSkill, presetGroups, type SkillForm } from "@frontend/lib/skills";
import { invalidateSkills, loadSkillDetail, loadSkillList, type SkillList } from "@frontend/lib/use-skills";
import { PageHeader } from "@frontend/components/page-header";
import { useToast } from "@frontend/components/toast";
import { IconChevronRight } from "@frontend/components/icons";

// Direction: part of RepostAI's studio look (warm paper / studio black, IBM Plex, one tally-orange accent).
// A skill is a recipe card for an edit; the page reads like a reference shelf: a list to pick from, then the
// recipe in full (its notes as written, its settings grouped the way an editor thinks: pacing, framing, zoom,
// transitions, captions, hook, grade, audio). Colour is kept for status (built-in vs yours, errors) and the
// single primary action of the duplicate form.

const REFRAME_MODES = [
  { value: "subject", label: "Follow the subject" },
  { value: "center", label: "Centre crop" },
  { value: "fit-blur", label: "Whole frame on blur" },
];
const CAPTION_EFFECTS = [
  { value: "karaoke", label: "Karaoke (word by word)" },
  { value: "pop", label: "Pop-in words" },
  { value: "fill", label: "Fill sweep" },
  { value: "line", label: "Plain lines" },
];

function errorText(error: SkillLoadError) {
  if (typeof error === "string") return error;
  const folder = error.dir ? error.dir.split(/[\\/]/).filter(Boolean).pop() : null;
  return folder ? `${folder}: ${error.error}` : error.error;
}

export default function SkillsPage() {
  const toast = useToast();
  const detailRef = useRef<HTMLElement>(null);
  const [list, setList] = useState<SkillList | null | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null | undefined>(undefined);
  const [mode, setMode] = useState<"view" | "duplicate">("view");

  const refresh = useCallback(async (select?: string | null) => {
    const next = await loadSkillList(true);
    setList(next);
    if (next) {
      setSelectedId((current) => {
        const wanted = select ?? current;
        if (wanted && next.skills.some((skill) => skill.id === wanted)) return wanted;
        return next.skills[0]?.id ?? null;
      });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!selectedId) {
      // While the list loads the detail shows its skeleton; afterwards an empty list has nothing to show.
      if (list !== undefined) setDetail(null);
      return;
    }
    let cancelled = false;
    setDetail(undefined);
    void loadSkillDetail(selectedId).then((next) => {
      if (!cancelled) setDetail(next);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, list]);

  function select(id: string) {
    setSelectedId(id);
    setMode("view");
    // On a phone the detail sits under the list: bring it into view.
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  const skills = list?.skills ?? [];
  const errors = list?.errors ?? [];

  return (
    <div className="space-y-8 max-w-6xl mx-auto min-w-0">
      <PageHeader
        kicker="Skills"
        title="Edit styles"
        lede="A skill is how a clip gets edited: where to cut, how to frame and zoom, the caption style, the title card, the grade and the sound. Duplicate one to make your own."
        actions={
          <Link href="/desk" className="btn btn-ghost btn-sm">
            Back to desk
          </Link>
        }
      />

      {errors.length > 0 ? (
        <section className="alert alert-bad flex-col" aria-labelledby="skill-errors-title">
          <h2 id="skill-errors-title" className="font-semibold">
            {errors.length === 1 ? "1 skill could not load" : `${errors.length} skills could not load`}
          </h2>
          <ul className="list-disc pl-5 space-y-1 break-words">
            {errors.map((error, index) => (
              <li key={`${index}-${errorText(error)}`}>{errorText(error)}</li>
            ))}
          </ul>
          <p>Fix the folder on the server, or delete it. The other skills work as normal.</p>
        </section>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] items-start">
        <section aria-labelledby="skill-list-title" className="space-y-3 min-w-0">
          <h2 id="skill-list-title" className="section-title">
            {list === undefined ? "Skills" : `${skills.length} skills`}
          </h2>
          {list === undefined ? (
            <div className="space-y-2" aria-busy="true">
              <div className="skel h-20 rounded-xl" />
              <div className="skel h-20 rounded-xl" />
              <div className="skel h-20 rounded-xl" />
            </div>
          ) : list === null ? (
            <p className="text-xs text-bad" role="alert">
              Can&apos;t reach the RepostAI server. Check that the backend is running, then reload.
            </p>
          ) : skills.length === 0 ? (
            <p className="text-xs text-[var(--fg-muted)]">No skills found on the server.</p>
          ) : (
            <ul className="space-y-2">
              {skills.map((skill) => (
                <li key={skill.id}>
                  <SkillRow skill={skill} selected={skill.id === selectedId} onSelect={() => select(skill.id)} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section ref={detailRef} className="panel p-5 sm:p-6 min-w-0 scroll-mt-24" aria-live="polite" aria-busy={detail === undefined}>
          {detail === undefined ? (
            <div className="space-y-3">
              <div className="skel h-7 w-48" />
              <div className="skel h-4 w-full" />
              <div className="skel h-40 w-full" />
            </div>
          ) : detail === null ? (
            <p className="text-xs text-[var(--fg-muted)]">
              {list === null ? "Nothing to show." : "Choose a skill to see how it edits."}
            </p>
          ) : mode === "duplicate" ? (
            <DuplicateForm
              source={detail}
              taken={skills.map((skill) => skill.id)}
              onCancel={() => setMode("view")}
              onSaved={async (saved) => {
                invalidateSkills();
                toast.success(`Saved “${saved.name}”. It is now in the edit style menu.`);
                setMode("view");
                await refresh(saved.id);
              }}
            />
          ) : (
            <SkillView
              skill={detail}
              onDuplicate={() => setMode("duplicate")}
              onDeleted={async (deleted) => {
                invalidateSkills();
                toast.success(`Deleted “${deleted.name}”`);
                await refresh(null);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function SkillRow({ skill, selected, onSelect }: { skill: SkillSummary; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`panel-card w-full p-3.5 text-left space-y-1.5 ${
        selected ? "!border-[var(--tally-border)] bg-[var(--tally-bg)]" : ""
      }`}
    >
      <span className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-[var(--fg-bright)]">{skill.name}</span>
        <span className={`pill ${skill.source === "user" ? "pill-tally" : ""}`}>
          {skill.source === "user" ? "Yours" : "Built-in"}
        </span>
      </span>
      <span className="block text-xs leading-relaxed text-[var(--fg-muted)]">{skill.description}</span>
      {skill.overridesBuiltin || skill.extends ? (
        <span className="block text-[11px] text-[var(--fg-muted)]">
          {skill.overridesBuiltin ? "Replaces the built-in skill with this id" : `Based on ${skill.extends}`}
        </span>
      ) : null}
      {skill.tags.length > 0 ? (
        <span className="flex flex-wrap gap-1 pt-0.5">
          {skill.tags.map((tag) => (
            <span key={tag} className="timecode text-[10px] px-1.5 py-0.5 rounded glass-chip text-[var(--fg-muted)]">
              {tag}
            </span>
          ))}
        </span>
      ) : null}
    </button>
  );
}

function SkillView({
  skill,
  onDuplicate,
  onDeleted,
}: {
  skill: SkillDetail;
  onDuplicate: () => void;
  onDeleted: (skill: SkillDetail) => void | Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = presetGroups(skill.preset);

  useEffect(() => {
    setConfirming(false);
    setError(null);
  }, [skill.id]);

  async function remove() {
    setDeleting(true);
    setError(null);
    try {
      await deleteSkill(skill.id);
      await onDeleted(skill);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the skill");
      setDeleting(false);
    }
  }

  return (
    <article className="space-y-6" aria-labelledby="skill-title">
      <header className="space-y-3">
        <div className="space-y-1">
          <p className="timecode text-[11px] text-[var(--fg-muted)] break-all">
            {skill.id} · v{skill.version} · {skill.source === "user" ? "yours" : "built-in"}
            {skill.extends ? ` · based on ${skill.extends}` : ""}
          </p>
          <h2 id="skill-title" className="page-title text-[1.5rem] sm:text-[1.75rem]">
            {skill.name}
          </h2>
          <p className="text-sm text-[var(--fg-muted)] leading-relaxed max-w-2xl">{skill.description}</p>
        </div>
        {skill.bestFor.length > 0 ? (
          <p className="text-xs text-[var(--fg-muted)]">
            Best for: <span className="text-[var(--fg)]">{skill.bestFor.map((kind) => kind.replaceAll("_", " ")).join(", ")}</span>
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary btn-sm" onClick={onDuplicate}>
            Duplicate and edit
          </button>
          {skill.source === "user" && !confirming ? (
            <button type="button" className="btn btn-quiet btn-sm btn-danger-quiet" onClick={() => setConfirming(true)}>
              Delete
            </button>
          ) : null}
        </div>
        {confirming ? (
          <div className="alert alert-bad flex-col sm:flex-row sm:items-center sm:justify-between gap-3" role="group" aria-label="Confirm delete">
            <p>
              Delete “{skill.name}”? Its folder is removed from the server and cannot be restored.
              {skill.overridesBuiltin ? " The built-in skill with this id comes back." : ""}
            </p>
            <div className="flex shrink-0 gap-2">
              <button type="button" className="btn btn-danger btn-xs" disabled={deleting} onClick={() => void remove()}>
                {deleting ? "Deleting…" : `Delete ${skill.name}`}
              </button>
              <button type="button" className="btn btn-ghost btn-xs" disabled={deleting} onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : null}
        {error ? (
          <p className="text-xs text-bad" role="alert">
            {error}
          </p>
        ) : null}
      </header>

      <section className="space-y-3" aria-labelledby="skill-settings-title">
        <h3 id="skill-settings-title" className="section-title">
          Settings
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          {groups.map((group) => (
            <div key={group.key} className="cell p-3 min-w-0">
              <h4 className="text-xs font-semibold text-[var(--fg)] mb-1.5">{group.label}</h4>
              <dl className="space-y-1 text-[11px]">
                {group.rows.map((row) => (
                  <div key={row.key} className="flex justify-between gap-3">
                    <dt className="text-[var(--fg-muted)] shrink-0">{row.label}</dt>
                    <dd className="timecode text-[var(--fg)] text-right min-w-0 break-words">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        {skill.assets.length > 0 ? (
          <p className="text-xs text-[var(--fg-muted)] break-words">Files: {skill.assets.join(", ")}</p>
        ) : null}
      </section>

      <details className="disclosure" open>
        <summary className="flex min-h-9 items-center gap-2">
          <IconChevronRight className="disclosure-chevron h-3.5 w-3.5 text-[var(--fg-muted)]" aria-hidden="true" />
          <span className="section-title">Notes for the Director</span>
        </summary>
        <pre className="mt-3 max-h-[32rem] overflow-auto cell p-3.5 text-xs font-mono leading-relaxed text-[var(--fg)] whitespace-pre-wrap break-words">
          {skill.body}
        </pre>
      </details>
    </article>
  );
}

function DuplicateForm({
  source,
  taken,
  onCancel,
  onSaved,
}: {
  source: SkillDetail;
  taken: string[];
  onCancel: () => void;
  onSaved: (skill: SkillDetail) => void | Promise<void>;
}) {
  const id = useId();
  const [form, setForm] = useState<SkillForm>(() => formFromSkill(source, taken));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const grades: string[] = Array.isArray(source.preset.grade?.allowedPresets) ? source.preset.grade.allowedPresets : [form.gradePreset];
  const hasMusic = Boolean(source.preset.audio?.music?.sound);
  const idValid = /^[a-z0-9][a-z0-9-]{1,47}$/.test(form.id);
  const set = <K extends keyof SkillForm>(key: K, value: SkillForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!idValid) {
      setError("The id needs 2 to 48 characters: lowercase letters, digits and dashes, starting with a letter or digit.");
      return;
    }
    if (taken.includes(form.id)) {
      setError(`A skill with the id “${form.id}” already exists. Choose another id.`);
      return;
    }
    if (!form.name.trim() || !form.description.trim()) {
      setError("Give the skill a name and a one-line description.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { skill } = await saveSkill(duplicateInput(source, form));
      await onSaved(skill);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The skill could not be saved");
      setSaving(false);
    }
  }

  const field = (suffix: string) => `${id}-${suffix}`;

  return (
    <form onSubmit={submit} className="space-y-5" noValidate aria-labelledby={field("title")}>
      <div className="space-y-1">
        <p className="timecode text-[11px] text-[var(--fg-muted)]">Based on {source.name}</p>
        <h2 id={field("title")} className="page-title text-[1.5rem] sm:text-[1.75rem]">
          Duplicate and edit
        </h2>
        <p className="text-sm text-[var(--fg-muted)] leading-relaxed max-w-2xl">
          Your copy follows “{source.name}” in everything you do not change here.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={field("id")} className="text-xs font-medium text-[var(--fg)]">
            Id
          </label>
          <input
            id={field("id")}
            className="field text-sm timecode"
            value={form.id}
            maxLength={48}
            onChange={(event) => set("id", event.target.value.toLowerCase())}
            aria-invalid={!idValid ? "true" : undefined}
            aria-describedby={field("id-help")}
            spellCheck={false}
          />
          <p id={field("id-help")} className="text-[11px] text-[var(--fg-muted)]">
            Lowercase letters, digits and dashes.
          </p>
        </div>
        <div className="space-y-1">
          <label htmlFor={field("name")} className="text-xs font-medium text-[var(--fg)]">
            Name
          </label>
          <input id={field("name")} className="field text-sm" value={form.name} maxLength={60} onChange={(event) => set("name", event.target.value)} />
        </div>
      </div>
      <div className="space-y-1">
        <label htmlFor={field("description")} className="text-xs font-medium text-[var(--fg)]">
          Description
        </label>
        <input
          id={field("description")}
          className="field text-sm"
          value={form.description}
          maxLength={200}
          onChange={(event) => set("description", event.target.value)}
        />
      </div>

      <fieldset className="space-y-4 border-t border-[var(--border)] pt-4">
        <legend className="section-title">Common settings</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor={field("silence")} className="text-xs font-medium text-[var(--fg)]">
              Cut pauses longer than (seconds)
            </label>
            <input
              id={field("silence")}
              type="number"
              className="field text-sm"
              min={0.15}
              max={3}
              step={0.05}
              value={form.minSilenceSec}
              onChange={(event) => set("minSilenceSec", Number(event.target.value))}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={field("reframe")} className="text-xs font-medium text-[var(--fg)]">
              Framing
            </label>
            <select id={field("reframe")} className="field text-sm" value={form.reframeMode} onChange={(event) => set("reframeMode", event.target.value)}>
              {REFRAME_MODES.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={field("effect")} className="text-xs font-medium text-[var(--fg)]">
              Caption effect
            </label>
            <select id={field("effect")} className="field text-sm" value={form.captionEffect} onChange={(event) => set("captionEffect", event.target.value)}>
              {CAPTION_EFFECTS.map((effect) => (
                <option key={effect.value} value={effect.value}>
                  {effect.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={field("grade")} className="text-xs font-medium text-[var(--fg)]">
              Grade
            </label>
            <select id={field("grade")} className="field text-sm" value={form.gradePreset} onChange={(event) => set("gradePreset", event.target.value)}>
              {grades.map((grade) => (
                <option key={grade} value={grade}>
                  {grade.charAt(0).toUpperCase() + grade.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor={field("loudness")} className="text-xs font-medium text-[var(--fg)]">
              Loudness (LUFS, −24 to −9)
            </label>
            <input
              id={field("loudness")}
              type="number"
              className="field text-sm"
              min={-24}
              max={-9}
              step={1}
              value={form.loudnessLufs}
              onChange={(event) => set("loudnessLufs", Number(event.target.value))}
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={field("zoom")} className="inline-flex min-h-6 items-center gap-2 text-xs font-medium text-[var(--fg)]">
                <input
                  id={field("zoom")}
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--btn-primary-bg)]"
                  checked={form.zoomEnabled}
                  onChange={(event) => set("zoomEnabled", event.target.checked)}
                />
                Zooms
              </label>
              <output htmlFor={field("scale")} className="timecode text-[11px] text-[var(--fg-muted)]">
                {form.zoomEnabled ? `${form.zoomScale.toFixed(2)}×` : "off"}
              </output>
            </div>
            <label htmlFor={field("scale")} className="sr-only">
              Zoom strength
            </label>
            <input
              id={field("scale")}
              type="range"
              min={1.02}
              max={1.5}
              step={0.01}
              value={form.zoomScale}
              disabled={!form.zoomEnabled}
              onChange={(event) => set("zoomScale", Number(event.target.value))}
              className="w-full accent-[var(--btn-primary-bg)]"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {(
            [
              ["captionUppercase", "Uppercase captions"],
              ["hookEnabled", "Title card at the start"],
              ...(hasMusic ? ([["musicEnabled", "Music bed"]] as const) : []),
              ["sfxEnabled", "Sound effects"],
            ] as Array<[keyof SkillForm, string]>
          ).map(([key, label]) => (
            <label key={key} className="inline-flex min-h-6 items-center gap-2 text-xs text-[var(--fg)]">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[var(--btn-primary-bg)]"
                checked={Boolean(form[key])}
                onChange={(event) => set(key, event.target.checked as never)}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-1">
        <label htmlFor={field("body")} className="text-xs font-medium text-[var(--fg)]">
          Notes for the Director
        </label>
        <textarea
          id={field("body")}
          className="field text-xs font-mono leading-relaxed"
          rows={10}
          value={form.body}
          onChange={(event) => set("body", event.target.value)}
        />
        <p className="text-[11px] text-[var(--fg-muted)]">How and when to use this style, in plain sentences. The Director reads it.</p>
      </div>

      {error ? (
        <p className="alert alert-bad break-words" role="alert">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
          {saving ? "Saving…" : "Save as my skill"}
        </button>
      </div>
    </form>
  );
}
