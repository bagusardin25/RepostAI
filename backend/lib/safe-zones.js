/**
 * Where each app draws its own UI over a full-screen 9:16 video, as shares of the frame.
 * A copy of COVERED_AREAS in frontend/lib/safe-zones.ts (safe-zones.test.js fails when they drift).
 */
export const SAFE_AREAS = {
  tiktok: [
    { label: "Tabs", x: 0, y: 0, w: 1, h: 0.08 },
    { label: "Buttons", x: 0.85, y: 0.35, w: 0.15, h: 0.45 },
    { label: "Caption & username", x: 0, y: 0.8, w: 1, h: 0.2 },
  ],
  instagram: [
    { label: "Header", x: 0, y: 0, w: 1, h: 0.12 },
    { label: "Buttons", x: 0.85, y: 0.45, w: 0.15, h: 0.3 },
    { label: "Caption & username", x: 0, y: 0.75, w: 1, h: 0.25 },
  ],
  x: [
    { label: "Header", x: 0, y: 0, w: 1, h: 0.06 },
    { label: "Player controls", x: 0, y: 0.85, w: 1, h: 0.15 },
  ],
};

const FRAME_HEIGHT = 1920;
/** Side margins clear of the button column on TikTok and Instagram; narrower on X. */
const SIDE_MARGIN = { tiktok: 160, instagram: 160, x: 90 };

function areasFor(platform) {
  return SAFE_AREAS[platform] ?? SAFE_AREAS.tiktok;
}

/** Share of the frame height covered at the bottom by a full-width bar. */
export function bottomCoveredShare(platform) {
  return areasFor(platform)
    .filter((a) => a.w === 1 && Math.abs(a.y + a.h - 1) < 1e-9)
    .reduce((max, a) => Math.max(max, a.h), 0);
}

/** Share of the frame height covered at the top by a full-width bar. */
export function topCoveredShare(platform) {
  return areasFor(platform)
    .filter((a) => a.y === 0 && a.w === 1)
    .reduce((max, a) => Math.max(max, a.h), 0);
}

/**
 * ASS placement of burned subtitles. `lower` = bottom-centre (alignment 2) above the app's caption area;
 * `center` = middle-centre (alignment 5), where marginV is ignored.
 */
export function subtitleMargins(platform, position = "lower") {
  const side = SIDE_MARGIN[platform] ?? SIDE_MARGIN.tiktok;
  if (position === "center") return { alignment: 5, marginL: side, marginR: side, marginV: 0 };
  const marginV = Math.round((bottomCoveredShare(platform) + 0.03) * FRAME_HEIGHT);
  return { alignment: 2, marginL: side, marginR: side, marginV };
}

/** Top margin of the hook card: just below the app's top bar. */
export function hookMarginV(platform) {
  return Math.round((topCoveredShare(platform) + 0.03) * FRAME_HEIGHT);
}
