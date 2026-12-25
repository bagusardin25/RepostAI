import type { ReEditRequest, SaveSkillInput, SkillDetail, SkillPreset } from "@frontend/lib/api";

/** The desk remembers the last edit style per browser. "" means Auto (the Director picks per clip). */
export const EDIT_STYLE_STORAGE_KEY = "repostai.editStyle";

export function readStoredEditStyle(): string {
  try {
    return window.localStorage.getItem(EDIT_STYLE_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function storeEditStyle(skillId: string) {
  try {
    if (skillId) window.localStorage.setItem(EDIT_STYLE_STORAGE_KEY, skillId);
    else window.localStorage.removeItem(EDIT_STYLE_STORAGE_KEY);
  } catch {
    // Private windows and blocked storage: the choice just is not remembered.
  }
}

// --- Preset display ---

export const PRESET_GROUPS: Array<{ key: string; label: string }> = [
  { key: "pacing", label: "Pacing" },
  { key: "reframe", label: "Framing" },
  { key: "zoom", label: "Zoom" },
  { key: "transitions", label: "Transitions" },
  { key: "subtitles", label: "Captions" },
  { key: "hook", label: "Hook" },
  { key: "grade", label: "Grade" },
  { key: "audio", label: "Audio" },
  { key: "output", label: "Output" },
];

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    return value.map((item) => (Array.isArray(item) || (item && typeof item === "object") ? JSON.stringify(item) : String(item))).join(", ");
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key} ${Array.isArray(item) ? item.join("–") : String(item)}`)
      .join(", ");
  }
  return String(value);
}

/** "maxWordsPerCue" -> "max words per cue". */
export function humanKey(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/\./g, " · ")
    .toLowerCase();
}

/** Flattens one preset group into label/value rows; nested objects become "music · gain db". */
export function presetRows(group: unknown, prefix = ""): Array<{ key: string; label: string; value: string }> {
  if (!group || typeof group !== "object" || Array.isArray(group)) return [];
  const rows: Array<{ key: string; label: string; value: string }> = [];
  for (const [key, value] of Object.entries(group as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    // Small value objects (per-platform ranges, a focus point) read best on one line.
    const inline = key === "targetDurationSec" || key === "defaultFocus";
    if (value && typeof value === "object" && !Array.isArray(value) && !inline) {
      rows.push(...presetRows(value, path));
    } else {
      rows.push({ key: path, label: humanKey(path), value: formatValue(value) });
    }
  }
  return rows;
}

/** The preset grouped as the Skills page shows it. */
export function presetGroups(preset: SkillPreset | null | undefined) {
  if (!preset) return [];
  return PRESET_GROUPS.filter((group) => preset[group.key]).map((group) => ({
    ...group,
    rows: presetRows(preset[group.key]),
  }));
}

// --- Duplicate and edit ---

/** The common parameters the duplicate form exposes. */
export type SkillForm = {
  id: string;
  name: string;
  description: string;
  body: string;
  minSilenceSec: number;
  reframeMode: string;
  zoomEnabled: boolean;
  zoomScale: number;
  captionEffect: string;
  captionUppercase: boolean;
  hookEnabled: boolean;
  gradePreset: string;
  loudnessLufs: number;
  musicEnabled: boolean;
  sfxEnabled: boolean;
};

/** A free id for the copy: "punchy-talking-head-copy", then "-copy-2", … (max 48 chars). */
export function suggestCopyId(id: string, taken: Iterable<string>) {
  const used = new Set(taken);
  const base = `${id}`.slice(0, 40).replace(/-+$/, "");
  let candidate = `${base}-copy`;
  for (let n = 2; used.has(candidate); n += 1) candidate = `${base}-copy-${n}`;
  return candidate;
}

export function formFromSkill(skill: SkillDetail, taken: Iterable<string>): SkillForm {
  const p = skill.preset;
  return {
    id: suggestCopyId(skill.id, taken),
    name: `${skill.name} (copy)`.slice(0, 60),
    description: skill.description,
    body: skill.body,
    minSilenceSec: Number(p.pacing?.minSilenceSec ?? 0.5),
    reframeMode: String(p.reframe?.mode ?? "subject"),
    zoomEnabled: Boolean(p.zoom?.enabled),
    zoomScale: Number(p.zoom?.scale ?? 1.1),
    captionEffect: String(p.subtitles?.effect ?? "line"),
    captionUppercase: Boolean(p.subtitles?.uppercase),
    hookEnabled: Boolean(p.hook?.enabled),
    gradePreset: String(p.grade?.preset ?? "clean"),
    loudnessLufs: Number(p.audio?.loudnessLufs ?? -14),
    musicEnabled: Boolean(p.audio?.music?.enabled),
    sfxEnabled: Boolean(p.audio?.sfx?.enabled),
  };
}

function setPath(target: Record<string, any>, path: string[], value: unknown) { // eslint-disable-line @typescript-eslint/no-explicit-any
  let node = target;
  for (const key of path.slice(0, -1)) {
    node[key] = node[key] && typeof node[key] === "object" ? node[key] : {};
    node = node[key];
  }
  node[path[path.length - 1]] = value;
}

/**
 * The save body for a duplicate: `extends` = the source id, and only the parameters that differ
 * from the source, so the copy keeps following everything else in it.
 */
export function duplicateInput(source: SkillDetail, form: SkillForm): SaveSkillInput {
  const p = source.preset;
  const preset: SkillPreset = { schemaVersion: p.schemaVersion ?? 1, extends: source.id };
  const changed = (path: string[], value: unknown) => {
    let current: any = p; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const key of path) current = current?.[key];
    if (current !== value) setPath(preset, path, value);
  };
  changed(["pacing", "minSilenceSec"], form.minSilenceSec);
  changed(["reframe", "mode"], form.reframeMode);
  changed(["zoom", "enabled"], form.zoomEnabled);
  if (form.zoomEnabled) {
    changed(["zoom", "scale"], form.zoomScale);
    if (form.zoomScale > Number(p.zoom?.maxScale ?? 1.6)) setPath(preset, ["zoom", "maxScale"], form.zoomScale);
  }
  changed(["subtitles", "effect"], form.captionEffect);
  changed(["subtitles", "uppercase"], form.captionUppercase);
  changed(["hook", "enabled"], form.hookEnabled);
  changed(["grade", "preset"], form.gradePreset);
  changed(["audio", "loudnessLufs"], form.loudnessLufs);
  changed(["audio", "music", "enabled"], form.musicEnabled);
  changed(["audio", "sfx", "enabled"], form.sfxEnabled);
  return {
    id: form.id.trim(),
    name: form.name.trim(),
    description: form.description.trim(),
    version: "1.0.0",
    tags: source.tags,
    bestFor: source.bestFor,
    body: form.body,
    preset,
  };
}

// --- Re-edit ---

export type ReEditChoices = {
  skillId: string;
  captionEffect: string;
  zoomEnabled: boolean;
  zoomScale: number;
  gradePreset: string;
  musicEnabled: boolean;
  sfxEnabled: boolean;
  hook: string;
  instructions: string;
};

/** The controls start from the chosen skill's own values, so an untouched control sends nothing. */
export function choicesFromPreset(skillId: string, preset: SkillPreset | null | undefined, hook: string): ReEditChoices {
  return {
    skillId,
    captionEffect: String(preset?.subtitles?.effect ?? "line"),
    zoomEnabled: Boolean(preset?.zoom?.enabled),
    zoomScale: clampZoom(Number(preset?.zoom?.scale ?? 1.15)),
    gradePreset: String(preset?.grade?.preset ?? "clean"),
    musicEnabled: Boolean(preset?.audio?.music?.enabled),
    sfxEnabled: Boolean(preset?.audio?.sfx?.enabled),
    hook,
    instructions: "",
  };
}

export const ZOOM_MIN = 1.05;
export const ZOOM_MAX = 1.35;

export function clampZoom(value: number) {
  if (!Number.isFinite(value)) return 1.15;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100));
}

/**
 * Builds the re-edit body. Tweaks hold only what differs from the chosen skill's preset; a hook is sent
 * only when it differs from the title already in the video; instructions only when Claude can read them.
 */
export function buildReEditRequest(
  choices: ReEditChoices,
  context: { currentSkillId: string | null; preset: SkillPreset | null | undefined; titleCard: string; claudeConfigured: boolean },
): ReEditRequest {
  const request: ReEditRequest = {};
  const preset = context.preset ?? {};
  if (choices.skillId && choices.skillId !== context.currentSkillId) request.skillId = choices.skillId;

  const tweaks: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (preset.subtitles && choices.captionEffect !== preset.subtitles.effect) setPath(tweaks, ["subtitles", "effect"], choices.captionEffect);
  if (preset.zoom) {
    if (choices.zoomEnabled !== Boolean(preset.zoom.enabled)) setPath(tweaks, ["zoom", "enabled"], choices.zoomEnabled);
    const scale = clampZoom(choices.zoomScale);
    if (choices.zoomEnabled && scale !== Number(preset.zoom.scale)) {
      setPath(tweaks, ["zoom", "scale"], scale);
      if (scale > Number(preset.zoom.maxScale ?? ZOOM_MAX)) setPath(tweaks, ["zoom", "maxScale"], scale);
    }
  }
  if (preset.grade && choices.gradePreset !== preset.grade.preset) setPath(tweaks, ["grade", "preset"], choices.gradePreset);
  if (preset.audio?.music && choices.musicEnabled !== Boolean(preset.audio.music.enabled)) {
    setPath(tweaks, ["audio", "music", "enabled"], choices.musicEnabled);
  }
  if (preset.audio?.sfx && choices.sfxEnabled !== Boolean(preset.audio.sfx.enabled)) {
    setPath(tweaks, ["audio", "sfx", "enabled"], choices.sfxEnabled);
  }
  if (Object.keys(tweaks).length > 0) request.tweaks = tweaks;

  const hook = choices.hook.trim();
  if (hook && hook !== context.titleCard.trim()) request.hook = hook;
  const instructions = choices.instructions.trim();
  if (instructions && context.claudeConfigured) request.instructions = instructions;
  return request;
}

/** Text for a clip whose re-edit request would change nothing. */
export const NOTHING_TO_CHANGE = "Change the skill, a control, the hook or the instructions first.";
