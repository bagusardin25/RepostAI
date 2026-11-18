// Original music for RepostAI, written as MusicXML and rendered by MuseScore Studio (music-library.js).
// Each track is a short definition (key, tempo, chord loop, instruments); the notes are generated here,
// deterministically, so the same definition always gives the same score. No existing tune is used or imitated.

export const DIVISIONS = 4; // per quarter note: 16 units in a 4/4 bar
const BAR = 16;

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// chord tones in semitones above the key's tonic
export const CHORDS = {
  I: [0, 4, 7], ii: [2, 5, 9], iii: [4, 7, 11], IV: [5, 9, 12], V: [7, 11, 14], vi: [9, 12, 16], Vsus: [7, 12, 14],
};

/**
 * The library. `tonic` is the MIDI note of the key's tonic in octave 4 (60 = C4), `fifths` its key signature.
 * Parts: role (pad, arp, bass, melody, offbeat, pluck), GM program (1-128), volume (0-100), octave shift.
 */
export const TRACKS = [
  {
    id: "calm-piano", mood: "calm", name: "Calm piano", what: "Gentle piano arpeggios over soft strings (original, MuseScore Studio)",
    bpm: 84, tonic: 60, fifths: 0, progression: ["I", "V", "vi", "IV"], seed: 11, rhythm: [[8, 8], [4, 4, 8], [6, 2, 8]],
    parts: [
      { role: "arp", name: "Piano", program: 1, volume: 78 },
      { role: "pad", name: "Strings", program: 49, volume: 46 },
      { role: "bass", name: "Bass", program: 33, volume: 60, style: "whole" },
      { role: "melody", name: "Piano melody", program: 1, volume: 70 },
    ],
  },
  {
    id: "playful-pluck", mood: "playful", name: "Playful pluck", what: "Bouncy pizzicato and glockenspiel (original, MuseScore Studio)",
    bpm: 112, tonic: 67, fifths: 1, progression: ["I", "vi", "IV", "V"], seed: 23, rhythm: [[4, 2, 2, 4, 4], [2, 2, 4, 8], [4, 4, 4, 4]],
    parts: [
      { role: "pluck", name: "Pizzicato", program: 46, volume: 74 },
      { role: "melody", name: "Glockenspiel", program: 10, volume: 62 },
      { role: "bass", name: "Bass", program: 33, volume: 66, style: "quarters" },
      { role: "pad", name: "Strings", program: 49, volume: 34 },
    ],
  },
  {
    id: "upbeat-pop", mood: "upbeat", name: "Upbeat pop", what: "Driving piano offbeats, bass and marimba (original, MuseScore Studio)",
    bpm: 120, tonic: 62, fifths: 2, progression: ["vi", "IV", "I", "V"], seed: 37, rhythm: [[2, 2, 2, 2, 4, 4], [4, 2, 2, 8], [3, 3, 2, 4, 4]],
    parts: [
      { role: "offbeat", name: "Piano", program: 1, volume: 72 },
      { role: "bass", name: "Bass", program: 34, volume: 74, style: "eighths" },
      { role: "melody", name: "Marimba", program: 13, volume: 70 },
      { role: "pad", name: "Strings", program: 49, volume: 40 },
    ],
  },
  {
    id: "curious-woodwind", mood: "curious", name: "Curious woodwinds", what: "Tiptoeing clarinet, bassoon and pizzicato (original, MuseScore Studio)",
    bpm: 96, tonic: 65, fifths: -1, progression: ["vi", "ii", "Vsus", "V"], seed: 41, rhythm: [[2, 2, 4, 2, 2, 4], [4, 4, 8], [2, 2, 2, 2, 8]],
    parts: [
      { role: "melody", name: "Clarinet", program: 72, volume: 70 },
      { role: "bass", name: "Bassoon", program: 71, volume: 66, style: "quarters" },
      { role: "pluck", name: "Pizzicato", program: 46, volume: 58 },
    ],
  },
  {
    id: "chill-keys", mood: "chill", name: "Chill keys", what: "Warm electric piano, vibraphone and pad (original, MuseScore Studio)",
    bpm: 76, tonic: 63, fifths: -3, progression: ["IV", "iii", "ii", "I"], seed: 53, rhythm: [[8, 8], [6, 2, 4, 4], [12, 4]],
    parts: [
      { role: "pad", name: "Electric piano", program: 5, volume: 64 },
      { role: "bass", name: "Bass", program: 34, volume: 62, style: "halves" },
      { role: "melody", name: "Vibraphone", program: 12, volume: 58 },
      { role: "pad", name: "Warm pad", program: 90, volume: 36, octave: 0 },
    ],
  },
];

export const MOODS = TRACKS.map((t) => t.mood);
export const BARS = 32;

export function barSeconds(track) {
  return (60 / track.bpm) * 4;
}
export function trackSeconds(track, bars = BARS) {
  return Math.round(barSeconds(track) * bars * 1000) / 1000;
}

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ev = (pitches, dur) => ({ pitches, dur });
const rest = (dur) => ({ pitches: null, dur });

/** The bar's chord as MIDI notes near `base` (an octave's start). */
function chordNotes(track, symbol, base) {
  return CHORDS[symbol].map((s) => base + ((track.tonic % 12) + s));
}

function scaleNotes(track, lo, hi) {
  const out = [];
  for (let n = lo; n <= hi; n += 1) if (MAJOR.includes((((n - track.tonic) % 12) + 12) % 12)) out.push(n);
  return out;
}

/** Accompaniment for one bar (events summing to 16 units). */
export function accompanimentBar(track, part, symbol, { last = false } = {}) {
  const shift = (part.octave ?? 0) * 12;
  if (last) {
    const base = part.role === "bass" ? 36 : 48;
    return [ev(part.role === "bass" ? [base + (track.tonic % 12) + shift] : chordNotes(track, "I", base + 12 + shift), BAR)];
  }
  const mid = chordNotes(track, symbol, 48 + shift + 12); // around C4
  const root = 36 + shift + ((track.tonic % 12) + CHORDS[symbol][0]) % 12;
  const fifth = root + 7;
  switch (part.role) {
    case "pad":
      return [ev(mid, BAR)];
    case "arp": {
      const up = [mid[0], mid[1], mid[2], mid[0] + 12];
      return [0, 1, 2, 3, 2, 1, 0, 1].map((k) => ev([up[k]], 2));
    }
    case "offbeat":
      return [rest(2), ev(mid, 2), rest(2), ev(mid, 2), rest(2), ev(mid, 2), rest(2), ev(mid, 2)];
    case "pluck":
      return [ev([mid[0]], 4), ev([mid[2]], 4), ev([mid[1]], 4), ev([mid[2]], 4)];
    case "bass":
      if (part.style === "whole") return [ev([root], BAR)];
      if (part.style === "halves") return [ev([root], 8), ev([fifth > 52 ? fifth - 12 : fifth], 8)];
      if (part.style === "eighths") return Array.from({ length: 8 }, (_, k) => ev([k === 6 ? fifth : root], 2));
      return [ev([root], 4), ev([fifth], 4), ev([root], 4), ev([fifth], 4)];
    default:
      return [rest(BAR)];
  }
}

/**
 * The melody: 4-bar phrases in an A A B A form (32 bars). Notes on long or first beats are chord tones,
 * the others step through the scale; every fourth bar breathes, and the very last bar rests on the tonic.
 */
export function melodyBars(track, bars = BARS) {
  const lo = track.tonic + 7;
  const hi = track.tonic + 21;
  const scale = scaleNotes(track, lo, hi);
  const phrase = (seed) => {
    const rnd = mulberry(seed);
    let prev = track.tonic + 12;
    const out = [];
    for (let b = 0; b < 4; b += 1) {
      const symbol = track.progression[b % track.progression.length];
      if (b === 3) {
        const tones = chordNotes(track, symbol, 60).flatMap((n) => [n, n + 12]).filter((n) => n >= lo && n <= hi);
        const land = tones.reduce((best, n) => (Math.abs(n - prev) < Math.abs(best - prev) ? n : best), tones[0]);
        out.push([ev([land], 8), rest(8)]);
        prev = land;
        continue;
      }
      const rhythm = track.rhythm[Math.floor(rnd() * track.rhythm.length)];
      const bar = [];
      rhythm.forEach((dur, k) => {
        let note;
        if (k === 0 || dur >= 4) {
          const tones = chordNotes(track, symbol, 60).flatMap((n) => [n, n + 12]).filter((n) => n >= lo && n <= hi);
          const near = [...tones].sort((x, y) => Math.abs(x - prev) - Math.abs(y - prev));
          note = near[rnd() < 0.7 ? 0 : Math.min(1, near.length - 1)];
        } else {
          const at = scale.indexOf(scale.reduce((best, n) => (Math.abs(n - prev) < Math.abs(best - prev) ? n : best), scale[0]));
          const step = rnd() < 0.5 ? 1 : -1;
          note = scale[Math.max(0, Math.min(scale.length - 1, at + step))];
        }
        bar.push(ev([note], dur));
        prev = note;
      });
      out.push(bar);
    }
    return out;
  };
  const A = phrase(track.seed);
  const A2 = phrase(track.seed + 1);
  const B = phrase(track.seed + 2);
  const form = [A, A2, B, A];
  const all = [];
  for (let b = 0; b < bars; b += 1) all.push(form[Math.floor(b / 4) % 4][b % 4]);
  const tonicHigh = track.tonic + 12;
  all[bars - 1] = [ev([tonicHigh], BAR)];
  return all;
}

/* ---------- MusicXML ---------- */

const STEPS = ["C", "C", "D", "D", "E", "F", "F", "G", "G", "A", "A", "B"];
const SHARP = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
const TYPES = { 1: ["16th", false], 2: ["eighth", false], 3: ["eighth", true], 4: ["quarter", false], 6: ["quarter", true], 8: ["half", false], 12: ["half", true], 16: ["whole", false] };

function pitchXml(midi) {
  const pc = midi % 12;
  const octave = Math.floor(midi / 12) - 1;
  return `<pitch><step>${STEPS[pc]}</step>${SHARP[pc] ? "<alter>1</alter>" : ""}<octave>${octave}</octave></pitch>`;
}

function noteXml(event, voice = 1) {
  const [type, dot] = TYPES[event.dur] ?? (() => { throw new Error(`No note value for ${event.dur} sixteenths`); })();
  const tail = `<duration>${event.dur}</duration><voice>${voice}</voice><type>${type}</type>${dot ? "<dot/>" : ""}`;
  if (!event.pitches) return `<note><rest/>${tail}</note>`;
  return event.pitches.map((p, i) => `<note>${i > 0 ? "<chord/>" : ""}${pitchXml(p)}${tail}</note>`).join("");
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Every part's bars for a track: `[{ part, bars: Event[][] }]`. Each bar sums to 16 units. */
export function arrange(track, bars = BARS) {
  const melody = melodyBars(track, bars);
  return track.parts.map((part) => ({
    part,
    bars: part.role === "melody"
      ? melody
      : Array.from({ length: bars }, (_, b) => accompanimentBar(track, part, track.progression[b % track.progression.length], { last: b === bars - 1 })),
  }));
}

/** The MusicXML text (score-partwise 4.0) for a track. Pure. */
export function trackMusicXml(track, bars = BARS) {
  const parts = arrange(track, bars);
  const list = parts
    .map(({ part }, i) => {
      const id = `P${i + 1}`;
      return `<score-part id="${id}"><part-name>${esc(part.name)}</part-name><score-instrument id="${id}-I1"><instrument-name>${esc(part.name)}</instrument-name></score-instrument>` +
        `<midi-instrument id="${id}-I1"><midi-channel>${i + 1 >= 10 ? i + 2 : i + 1}</midi-channel><midi-program>${part.program}</midi-program><volume>${part.volume}</volume></midi-instrument></score-part>`;
    })
    .join("");
  const body = parts
    .map(({ part, bars: barList }, i) => {
      const bass = part.role === "bass";
      const measures = barList
        .map((events, b) => {
          const sum = events.reduce((n, e) => n + e.dur, 0);
          if (sum !== BAR) throw new Error(`${track.id} ${part.name} bar ${b + 1} has ${sum} units`);
          const head = b === 0
            ? `<attributes><divisions>${DIVISIONS}</divisions><key><fifths>${track.fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>` +
              `<clef><sign>${bass ? "F" : "G"}</sign><line>${bass ? 4 : 2}</line></clef></attributes>` +
              (i === 0 ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${track.bpm}</per-minute></metronome></direction-type><sound tempo="${track.bpm}"/></direction>` : "") +
              `<direction><direction-type><dynamics><mf/></dynamics></direction-type><sound dynamics="${Math.round(part.volume * 1.1)}"/></direction>`
            : "";
          return `<measure number="${b + 1}">${head}${events.map((e) => noteXml(e)).join("")}</measure>`;
        })
        .join("\n");
      return `<part id="P${i + 1}">\n${measures}\n</part>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
<work><work-title>${esc(track.name)}</work-title></work>
<identification><creator type="composer">RepostAI</creator><rights>Original composition generated by RepostAI</rights></identification>
<part-list>${list}</part-list>
${body}
</score-partwise>
`;
}
