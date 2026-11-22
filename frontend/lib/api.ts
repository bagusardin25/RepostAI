export type Analyzer = "claude" | "claude_saved" | "fallback" | "minds" | "minds_saved" | null;

export type JobStatus =
  | "queued"
  | "fetching_source"
  | "analyzing"
  | "editing"
  | "storyboard_review"
  | "rendering"
  | "checking"
  | "ready"
  | "failed"
  | "clipping";

export type ProgressStep =
  | "captions"
  | "download"
  | "probe"
  | "frames"
  | "director"
  | "fallback_plan"
  | "audio"
  | "edit_plan"
  | "edl"
  | "storyboard"
  | "render"
  | "checks";

/** Live step data the backend keeps while a pack is processing (null once done). */
export type JobProgress = {
  stage?: string;
  step?: ProgressStep;
  stageStartedAt?: number;
  updatedAt?: number;
  serverNow?: number;
  bytes?: number;
  done?: number;
  total?: number;
  platform?: string | null;
};

export type JobSummary = {
  id: string;
  sourceType: string;
  sourceTitle: string;
  sourceUrl?: string | null;
  durationSec: number | null;
  status: string;
  error: string | null;
  analyzer: Analyzer;
  /** Why the Director was not used, or what it reported (for example a fallback reason). */
  analyzerNote?: string | null;
  /** The edit style chosen when the pack started; null means the Director picks per clip. */
  skillId?: string | null;
  /** The pack waits for the creator to approve storyboards before rendering. */
  storyboardApproval?: boolean;
  createdAt: number;
  updatedAt?: number;
  hasTranscript: boolean;
  hasSourceVideo: boolean;
  sourceVideoUrl: string | null;
  clipCount?: number;
  pendingReview?: number;
  progress?: JobProgress | null;
  /** Started from a pull request preview; the live app leaves it out of its desk and style. */
  sandbox?: boolean;
};

export type FollowUp = {
  reminder: string;
  nextMove: string;
};

export type ContentArtifacts = {
  tiktokScript: { lines: string[]; onScreenText: string; cta: string };
  instagramCarousel: { slides: Array<{ title: string; body: string }> };
  xThread: { tweets: string[] };
  linkedinPost: { text: string };
};

export type VoiceScore = {
  score: number | null;
  max: number;
  label: string;
  detail: string;
  trend: "up" | "down" | "flat";
  approveRate: number;
  editRate: number;
  rejectRate: number;
  sampleSize: number;
};

export type WatchState = {
  enabled: boolean;
  channelUrl: string;
  channelId: string;
  lastVideoId: string;
  lastCheckedAt: number | null;
  lastError: string;
  lastJobId: string;
  intervalSec: number;
  polled?: boolean;
  enqueued?: boolean;
  jobId?: string;
};

export type VoiceApplied = {
  notes: string[];
  rejectedReasons: string[];
  preferredHooks?: string[];
  platformNotes: Partial<Record<string, string[]>>;
  score: number | null;
  sampleSize: number;
};

export type JobLineage = {
  firstJob: boolean;
  previousJobId: string | null;
  previousTitle: string | null;
  platforms: Array<{
    platform: string;
    first: boolean;
    previousHook: string | null;
    previousStatus: string | null;
    previousNote: string | null;
    currentHook: string;
    changed: boolean;
  }>;
};

export type JobDetail = JobSummary & {
  transcript: string;
  sourceKind?: string | null;
  followup?: FollowUp | null;
  artifacts?: ContentArtifacts | null;
  voiceApplied?: VoiceApplied | null;
};

export type ClipPackage = {
  id: string;
  jobId: string;
  platform: "tiktok" | "instagram" | "x";
  startSec: number;
  endSec: number;
  durationSec: number;
  aspectRatio: string;
  reason: string;
  hook: string;
  caption: string;
  hashtags: string[];
  status: "needs_review" | "approved" | "rejected" | "edited";
  reviewNote: string | null;
  videoUrl: string | null;
  displayCaption: string;
  displayHook: string;
  /** The hook as the creator saved it in review (null when unchanged). */
  editedHook?: string | null;
  editedCaption?: string | null;
  skillId: string | null;
  skillName: string | null;
  skillReason: string | null;
  planner: Planner;
  renderStatus: RenderStatus;
  renderError: string | null;
  renderRev: number;
  /** The title burned into the video (the hook as it was when the clip was edited). */
  titleCard: string | null;
  /** The title is part of the video, so the preview must not draw it again. */
  hookBurned: boolean;
  edit: EditSummary | null;
  checks: ClipChecks | null;
  assets: ClipAssets;
  /** Output-time caption lines of an edited clip (jump cuts move every timestamp). */
  transcriptCues: Array<{ start: number; end: number; text: string }> | null;
  storyboardTiles: Array<{ t: number; segment: string }> | null;
};

export type Planner = "claude" | "claude_saved" | "fallback" | null;

/**
 * skipped = no render possible (no source video or no ffmpeg); legacy = cut by the old pipeline.
 * A safe or plain render is "ready", with checks.renderMode saying so.
 */
export type RenderStatus = "pending" | "rendering" | "storyboard" | "ready" | "failed" | "skipped" | "legacy";

export type EditSummary = {
  durationSec: number;
  windowSec: number;
  removedSec: number;
  cuts: number;
  wordsRemoved: number;
  reframeMode: "subject" | "center" | "fit-blur";
  zooms: number;
  transitions: Partial<Record<"fade" | "flash" | "zoom" | "whip", number>>;
  subtitleEffect: "karaoke" | "pop" | "fill" | "line" | null;
  emphasisWords: number;
  hook: boolean;
  grade: string;
  lut: boolean;
  sfx: number;
  music: string | null;
  loudnessLufs: number;
  notes: string[];
};

export type CheckStatus = "pass" | "warn" | "fail";

export type ClipChecks = {
  status: CheckStatus;
  renderMode: "full" | "safe" | "plain";
  items: Array<{ id: string; status: CheckStatus | "skipped"; message: string }>;
};

export type ClipAssets = {
  srtUrl: string | null;
  assUrl: string | null;
  storyboardUrl: string | null;
  checksUrl: string | null;
  creditsUrl: string | null;
  edlUrl: string | null;
};

export type SkillSummary = {
  id: string;
  name: string;
  description: string;
  version: string;
  tags: string[];
  bestFor: string[];
  source: "builtin" | "user";
  overridesBuiltin: boolean;
  extends: string | null;
  valid: boolean;
};

export type SkillPreset = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export type SkillDetail = SkillSummary & {
  body: string;
  preset: SkillPreset;
  rawPreset: SkillPreset;
  assets: string[];
};

/** A skill folder that failed to load, as the registry reports it. */
export type SkillLoadError = { dir?: string; error: string } | string;

export type SaveSkillInput = {
  id: string;
  name: string;
  description: string;
  version?: string;
  tags?: string[];
  bestFor?: string[];
  body: string;
  preset: SkillPreset;
  override?: boolean;
};

export type MemoryRule = {
  id: string;
  text: string;
  kind: "keep" | "avoid";
  platform: "all" | "tiktok" | "instagram" | "x";
  scope: string;
  evidence: number;
  source: "claude" | "manual";
};

export type StyleMemoryView = {
  version: number;
  updatedAt: number | null;
  source: "claude" | "manual" | null;
  rules: MemoryRule[];
  skillPreferences: Array<{ skillId: string; platform: string; weight: number; reason: string }>;
  summary: string;
  changes: string[];
};

export type DirectorStatus = {
  /** Who plans packs and answers the chat: Claude, a Mind (Minds) or the rules. */
  provider?: "claude" | "minds" | "rules";
  minds?: { configured: boolean; ok: boolean; name?: string | null; mindId?: string | null; cognition?: number | null; error?: string };
  configured: boolean;
  ok: boolean;
  model: string;
  fallbacks: boolean;
  error: string | null;
  efforts: Record<"plan" | "edit" | "drafts" | "distill" | "followUp" | "chat", string>;
  tenets: string[];
  memory: StyleMemoryView;
  usage24h: { calls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheHitRatio: number };
};

export type DirectorMessage = {
  id: string;
  role: "user" | "director" | "event";
  kind: "chat" | "follow_up" | "memory_update" | "pack_event";
  text: string;
  jobId: string | null;
  createdAt: number;
  error?: string | null;
};

export type DirectorCall = {
  id: string;
  task: string;
  model: string | null;
  effort: string | null;
  ok: boolean;
  stopReason: string | null;
  errorKind: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  ms: number;
  createdAt: number;
  jobId?: string | null;
};

export type MemoryVersion = { version: number; createdAt: number; source: string | null; ruleCount: number };

export type ReEditRequest = {
  skillId?: string;
  tweaks?: Record<string, unknown>;
  hook?: string;
  instructions?: string;
  replan?: boolean;
};

export type SoundSummary = {
  id: string;
  origin: "code" | "kit" | "library" | "musescore";
  what: string;
  licence: string;
  attributionRequired: boolean;
  author: string;
  source: string | null;
};

export type Health = {
  ok: boolean;
  db: boolean;
  ports?: { frontend: number; backend: number };
  ffmpeg: {
    available: boolean;
    path?: string | null;
    version?: string | null;
    filters?: string[] | Record<string, boolean>;
    missing?: string[];
    note?: string;
  };
  claude: { configured: boolean; ok: boolean; model: string; fallbacks: boolean; error: string | null };
  videoKit: { configured: boolean; ok: boolean; dir: string | null };
  skills: { count: number; builtin: number; user: number; errors: SkillLoadError[] };
};

export type VoicePayload = {
  memory: {
    notes: string[];
    rejectedReasons: string[];
    preferredHooks?: string[];
    platformNotes: Partial<Record<string, string[]>>;
    score?: VoiceScore;
  };
  score?: VoiceScore | null;
  edits: Array<{
    id: string;
    clipId: string;
    jobId: string;
    platform: string;
    action: string;
    originalCaption: string;
    editedCaption: string | null;
    originalHook?: string | null;
    editedHook?: string | null;
    note: string | null;
    createdAt: number;
    laterJobs?: Array<{ id: string; sourceTitle: string; createdAt?: number }>;
  }>;
  reasonImpacts?: Array<{
    reason: string;
    laterJobs: Array<{ id: string; sourceTitle: string }>;
  }>;
};

function apiUrl(path: string) {
  const base = (process.env.NEXT_PUBLIC_BACKEND_ORIGIN || "").replace(/\/$/, "");
  return `${base}${path}`;
}

/** The API could not be reached, or answered without JSON (for example while it restarts). */
export class ApiUnreachableError extends Error {}

const UNREACHABLE = "Can't reach the RepostAI server. Check that the backend is running, then retry.";

async function parse<T>(res: Promise<Response> | Response): Promise<T> {
  let resolved: Response;
  try {
    resolved = await res;
  } catch {
    throw new ApiUnreachableError(UNREACHABLE);
  }
  const text = await resolved.text().catch(() => "");
  let data: (T & { error?: string }) | null = null;
  try {
    data = text ? (JSON.parse(text) as T & { error?: string }) : null;
  } catch {
    // A proxy error page is not JSON: the API is down or restarting.
  }
  if (!data) throw new ApiUnreachableError(UNREACHABLE);
  if (!resolved.ok) throw new Error(data.error || resolved.statusText || "Request failed");
  return data;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export function createJob(
  body: { youtubeUrl?: string; fixture?: boolean; file?: File; skillId?: string | null },
  options: { onUploadProgress?: (loaded: number, total: number) => void } = {},
) {
  // No skillId means Auto: the Director picks a skill per clip.
  const skillId = body.skillId || undefined;
  if (body.file) {
    const form = new FormData();
    if (body.youtubeUrl) form.set("youtubeUrl", body.youtubeUrl);
    if (body.fixture) form.set("fixture", "true");
    if (skillId) form.set("skillId", skillId);
    form.set("file", body.file);
    return uploadForm<{ job: JobSummary }>(apiUrl("/api/jobs"), form, options.onUploadProgress);
  }

  return parse<{ job: JobSummary }>(
    fetch(apiUrl("/api/jobs"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        youtubeUrl: body.youtubeUrl,
        fixture: body.fixture,
        skillId,
      }),
    }),
  );
}

// fetch() cannot report upload progress, so file uploads go through XHR.
function uploadForm<T>(url: string, form: FormData, onProgress?: (loaded: number, total: number) => void) {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.responseType = "text";
    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded, event.total);
      };
    }
    xhr.onload = () => {
      let data: (T & { error?: string }) | null = null;
      try {
        data = JSON.parse(xhr.responseText) as T & { error?: string };
      } catch {
        // fall through to the status check
      }
      if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
      else reject(new Error(data?.error || xhr.statusText || "Upload failed"));
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.send(form);
  });
}

export function listJobs() {
  return parse<{ jobs: JobSummary[] }>(fetch(apiUrl("/api/jobs")));
}

export function getJob(id: string) {
  return parse<{
    job: JobDetail;
    clips: ClipPackage[];
    artifacts?: ContentArtifacts | null;
    followup?: FollowUp | null;
    voiceApplied?: VoiceApplied | null;
    voiceSteered?: boolean;
    lineage?: JobLineage;
  }>(fetch(apiUrl(`/api/jobs/${id}`)));
}

export type CompareSideClip = {
  id: string | null;
  hook: string;
  caption: string;
  reason: string;
  status: string | null;
  reviewNote: string | null;
  startSec: number | null;
  endSec: number | null;
  durationSec: number | null;
  videoUrl: string | null;
};

export type JobComparePayload = {
  earlier: { job: JobDetail; clips: ClipPackage[] };
  later: { job: JobDetail; clips: ClipPackage[] };
  packages: Array<{
    platform: string;
    left: CompareSideClip | null;
    right: CompareSideClip | null;
    hookChanged: boolean;
    captionChanged: boolean;
    windowChanged: boolean;
    taughtBy: string | null;
  }>;
  teaching: VoicePayload["edits"];
  voiceApplied: VoiceApplied;
  voiceSteered: boolean;
  changedCount: number;
};

export function getJobCompare(a: string, b: string) {
  return parse<JobComparePayload>(
    fetch(apiUrl(`/api/jobs/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`)),
  );
}

export function retryJob(id: string) {
  return parse<{ ok: boolean }>(fetch(apiUrl(`/api/jobs/${id}`), { method: "POST" }));
}

export function deleteJob(id: string) {
  return parse<{ ok: boolean; id: string }>(fetch(apiUrl(`/api/jobs/${id}`), { method: "DELETE" }));
}


export function reviewClip(
  id: string,
  body: { action: "approve" | "reject" | "edit"; caption?: string; hook?: string; note?: string },
) {
  return parse<{ clip: ClipPackage }>(fetch(apiUrl(`/api/clips/${id}/review`), jsonInit("POST", body)));
}

export function getVoice() {
  return parse<VoicePayload>(fetch(apiUrl("/api/voice")));
}

export function getWatch() {
  return parse<{ watch: WatchState }>(fetch(apiUrl("/api/watch")));
}

export function saveWatch(body: { channelUrl: string; enabled: boolean }) {
  return parse<{ watch: WatchState }>(
    fetch(apiUrl("/api/watch"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

export function pollWatch() {
  return parse<{ watch: WatchState }>(
    fetch(apiUrl("/api/watch/poll"), {
      method: "POST",
    }),
  );
}

export function getHealth() {
  return parse<Health>(fetch(apiUrl("/api/health")));
}

// --- Re-edit and storyboards ---

export function reEditClip(id: string, body: ReEditRequest) {
  return parse<{ clip: ClipPackage }>(fetch(apiUrl(`/api/clips/${id}/re-edit`), jsonInit("POST", body)));
}

export function getClipEdl(id: string) {
  return parse<{ edl: Record<string, unknown>; summary: EditSummary }>(fetch(apiUrl(`/api/clips/${id}/edl`)));
}

/** The creator approved the storyboards: render the final videos. */
export function renderJob(id: string) {
  return parse<{ ok: boolean }>(fetch(apiUrl(`/api/jobs/${id}/render`), { method: "POST" }));
}

// --- Skills ---

export function listSkills() {
  return parse<{ skills: SkillSummary[]; defaultSkillId: string; errors: SkillLoadError[] }>(
    fetch(apiUrl("/api/skills")),
  );
}

export function getSkill(id: string) {
  return parse<{ skill: SkillDetail }>(fetch(apiUrl(`/api/skills/${encodeURIComponent(id)}`)));
}

export function saveSkill(input: SaveSkillInput) {
  return parse<{ skill: SkillDetail }>(fetch(apiUrl("/api/skills"), jsonInit("POST", input)));
}

export function deleteSkill(id: string) {
  return parse<{ deleted: boolean; restoredBuiltin: boolean }>(
    fetch(apiUrl(`/api/skills/${encodeURIComponent(id)}`), { method: "DELETE" }),
  );
}

export function listSounds() {
  return parse<{ sounds: SoundSummary[] }>(fetch(apiUrl("/api/sounds")));
}

// --- Director ---

export function getDirector() {
  return parse<DirectorStatus>(fetch(apiUrl("/api/director")));
}

export function getDirectorHistory(limit = 40) {
  return parse<{ messages: DirectorMessage[] }>(fetch(apiUrl(`/api/director/history?limit=${limit}`)));
}

export function sendDirectorMessage(text: string) {
  return parse<{ ok: boolean; queued: boolean; messageId: string }>(
    fetch(apiUrl("/api/director/messages"), jsonInit("POST", { text })),
  );
}

export function getDirectorMemory() {
  return parse<{ memory: StyleMemoryView; versions: MemoryVersion[] }>(fetch(apiUrl("/api/director/memory")));
}

export function addDirectorRule(rule: { text: string; kind: MemoryRule["kind"]; platform: MemoryRule["platform"]; scope: string }) {
  return parse<{ memory: StyleMemoryView }>(fetch(apiUrl("/api/director/rules"), jsonInit("POST", rule)));
}

export function deleteDirectorRule(id: string) {
  return parse<{ memory: StyleMemoryView }>(
    fetch(apiUrl(`/api/director/rules/${encodeURIComponent(id)}`), { method: "DELETE" }),
  );
}

export function getDirectorCalls(limit = 20) {
  return parse<{ calls: DirectorCall[] }>(fetch(apiUrl(`/api/director/calls?limit=${limit}`)));
}

export function formatTimecode(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}
