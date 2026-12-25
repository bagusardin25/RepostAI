/** Colour grades, LUT, vignette, grain and sharpening as ffmpeg filter strings (SPEC §E.4). */

/** Each preset is a list of `[filter name, filter string]` so a missing filter drops only itself. */
export const GRADE_PRESETS = {
  neutral: [],
  clean: [["eq", "eq=contrast=1.04:saturation=1.05"]],
  punchy: [
    ["eq", "eq=contrast=1.12:saturation=1.22:brightness=0.01"],
    ["curves", "curves=preset=medium_contrast"],
  ],
  warm: [
    ["colortemperature", "colortemperature=temperature=5600"],
    ["eq", "eq=contrast=1.04:saturation=1.08"],
  ],
  cool: [
    ["colortemperature", "colortemperature=temperature=7600"],
    ["eq", "eq=contrast=1.05:saturation=0.98"],
  ],
  cinematic: [
    ["colorbalance", "colorbalance=rs=-0.06:gs=-0.02:bs=0.08:rh=0.08:gh=0.02:bh=-0.06"],
    ["eq", "eq=contrast=1.10:saturation=0.92:gamma=0.97"],
    ["curves", "curves=preset=medium_contrast"],
  ],
  vivid: [["eq", "eq=contrast=1.08:saturation=1.35:brightness=0.01"]],
  mono: [
    ["hue", "hue=s=0"],
    ["eq", "eq=contrast=1.15"],
  ],
  vintage: [
    ["curves", "curves=preset=vintage"],
    ["eq", "eq=saturation=0.9:contrast=1.03"],
  ],
};

function has(caps, name) {
  return caps?.filters ? caps.filters[name] === true : true;
}

function num(x, decimals = 3) {
  return String(Number(Number(x).toFixed(decimals)));
}

/**
 * `gradeFilters(grade, caps, { lutFile, uid })` → `{ chain, notes }`.
 * `chain` joins with commas into one filter chain (the strength < 1 LUT element holds a split and a blend,
 * which is still one chain from the first to the last filter). `lutFile` is the file name inside the render
 * folder (null = no LUT available); `uid` keeps labels unique when a graph holds more than one.
 */
export function gradeFilters(grade, caps, { lutFile = null, uid = "" } = {}) {
  const chain = [];
  const notes = [];
  const parts = GRADE_PRESETS[grade.preset] ?? [];
  for (const [filter, text] of parts) {
    if (has(caps, filter)) chain.push(text);
    else notes.push(`The "${filter}" filter is missing, so the ${grade.preset} grade is partly applied`);
  }

  if (grade.lut && lutFile) {
    const strength = grade.lut.strength;
    if (!has(caps, "lut3d")) {
      notes.push("The lut3d filter is missing, so the colour look was skipped");
    } else if (strength >= 0.999) {
      chain.push(`lut3d=file=${lutFile}:interp=tetrahedral`);
    } else if (strength > 0.001) {
      if (has(caps, "blend") && has(caps, "split")) {
        chain.push(
          `split=2[gA${uid}][gB${uid}];[gB${uid}]lut3d=file=${lutFile}:interp=tetrahedral[gL${uid}];` +
            `[gA${uid}][gL${uid}]blend=all_mode=normal:all_opacity=${num(strength)}`,
        );
      } else {
        notes.push("The blend filter is missing, so the colour look was skipped");
      }
    }
  } else if (grade.lut && !lutFile) {
    notes.push("The colour look file was not available, so it was skipped");
  }

  if (grade.vignette >= 0.05) {
    if (has(caps, "vignette")) chain.push(`vignette=angle=${num(0.9 * grade.vignette)}`);
    else notes.push("The vignette filter is missing, so the vignette was skipped");
  }
  if (grade.grain >= 1) {
    if (has(caps, "noise")) chain.push(`noise=alls=${Math.round(grade.grain)}:allf=t`);
    else notes.push("The noise filter is missing, so the film grain was skipped");
  }
  if (grade.sharpen >= 0.05) {
    if (has(caps, "unsharp")) chain.push(`unsharp=lx=5:ly=5:la=${num(grade.sharpen, 2)}:cx=5:cy=5:ca=0`);
    else notes.push("The unsharp filter is missing, so sharpening was skipped");
  }
  return { chain, notes };
}
