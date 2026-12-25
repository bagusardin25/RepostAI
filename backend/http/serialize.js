import { getProgress } from "../pipeline/progress.js";
import { summarizeEdl } from "../pipeline/edit/edl.js";
import { listSkills } from "../pipeline/skills/registry.js";

function getFilename(filePath) {
  if (!filePath) return null;
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

export function publicJob(job) {
  // `plan` and `sourceMeta` are stored for the pipeline; the browser reads the clips instead.
  const { sourceVideoPath, transcript, plan, sourceMeta, ...rest } = job;
  const filename = getFilename(sourceVideoPath);
  return {
    ...rest,
    hasTranscript: Boolean(transcript && transcript.length > 0),
    hasSourceVideo: Boolean(sourceVideoPath),
    hasArtifacts: Boolean(job.artifacts),
    sourceVideoUrl: filename ? `/api/media/sources/${filename}` : null,
    progress: getProgress(job.id),
  };
}

export function publicJobDetail(job) {
  return {
    ...publicJob(job),
    transcript: job.transcript,
  };
}

/** Skill id -> display name, for the clip cards. A skill that was deleted since keeps its id as its name. */
export async function skillNameMap() {
  try {
    return new Map((await listSkills()).map((skill) => [skill.id, skill.name]));
  } catch {
    return new Map();
  }
}

const mediaUrl = (name) => (name ? `/api/media/clips/${name}` : null);

/** What a clip card needs from the stored report: id, status and the plain message of every check. */
export function publicChecks(report) {
  if (!report || !Array.isArray(report.checks)) return null;
  return {
    status: report.status,
    renderMode: report.renderMode ?? "full",
    items: report.checks.map((check) => ({ id: check.id, status: check.status, message: check.message })),
  };
}

/** The caption lines of an edited clip in output time (the .srt of the clip, as data). */
export function edlTranscriptCues(edl) {
  if (!edl?.subtitles?.enabled || !Array.isArray(edl.subtitles.cues) || edl.subtitles.cues.length === 0) return null;
  return edl.subtitles.cues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }));
}

export function publicClip(clip, { skillNames = null } = {}) {
  const { videoPath, edl, checks, assets, ...rest } = clip;
  const filename = getFilename(videoPath);
  const files = assets ?? {};
  let edit = null;
  if (edl) {
    try {
      edit = summarizeEdl(edl);
    } catch {
      edit = null;
    }
  }
  return {
    ...rest,
    videoUrl: filename ? `/api/media/clips/${filename}` : null,
    displayCaption: clip.editedCaption ?? clip.caption,
    displayHook: clip.editedHook ?? clip.hook,
    skillName: clip.skillId ? (skillNames?.get(clip.skillId) ?? clip.skillId) : null,
    hookBurned: edl?.hook?.enabled === true,
    edit,
    checks: publicChecks(checks),
    assets: {
      srtUrl: mediaUrl(files.srt),
      assUrl: mediaUrl(files.ass),
      storyboardUrl: mediaUrl(files.storyboard),
      checksUrl: mediaUrl(files.checks),
      creditsUrl: mediaUrl(files.credits),
      edlUrl: edl ? `/api/clips/${clip.id}/edl` : null,
    },
    transcriptCues: edlTranscriptCues(edl),
    storyboardTiles: Array.isArray(files.storyboardTiles) ? files.storyboardTiles : null,
  };
}
