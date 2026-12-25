// Generates the built-in 3D LUTs (spec C.6). Output is deterministic: running it twice gives
// byte-identical files. Run: node backend/scripts/make-luts.mjs [--out <file>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LUT_SIZE = 17;
export const LUT_TITLE = "RepostAI teal-orange";
export const DEFAULT_OUT = fileURLToPath(
  new URL("../skills/cinematic-story/assets/teal-orange.cube", import.meta.url),
);

const clamp01 = (x) => Math.min(1, Math.max(0, x));
// Gentle S-curve on [0, 1].
const curve = (x) => {
  const v = clamp01(x);
  return 0.75 * v + 0.25 * v * v * (3 - 2 * v);
};

/** One grid point: r, g, b in [0, 1] -> graded [r, g, b]. Shadows lean teal, highlights orange. */
export function tealOrange(r, g, b) {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const ws = (1 - luma) ** 2;
  const wh = luma ** 2;
  const r1 = r + 0.06 * wh - 0.05 * ws;
  const g1 = g + 0.01 * wh + 0.02 * ws;
  const b1 = b - 0.06 * wh + 0.07 * ws;
  return [curve(r1), curve(g1), curve(b1)];
}

/** The full .cube text: header, then size^3 rows with red changing fastest. */
export function buildTealOrangeCube() {
  const lines = [`TITLE "${LUT_TITLE}"`, `LUT_3D_SIZE ${LUT_SIZE}`];
  const last = LUT_SIZE - 1;
  for (let bi = 0; bi < LUT_SIZE; bi += 1) {
    for (let gi = 0; gi < LUT_SIZE; gi += 1) {
      for (let ri = 0; ri < LUT_SIZE; ri += 1) {
        const rgb = tealOrange(ri / last, gi / last, bi / last);
        lines.push(rgb.map((value) => value.toFixed(6)).join(" "));
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function writeLuts(out = DEFAULT_OUT) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buildTealOrangeCube());
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv.indexOf("--out");
  const out = flag !== -1 && process.argv[flag + 1] ? path.resolve(process.argv[flag + 1]) : DEFAULT_OUT;
  console.log(`wrote ${writeLuts(out)}`);
}
