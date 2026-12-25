import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assColour, assInline, assSafe, assTime, buildAss, countAssEvents, fitFontSize, lineWidth, splitIntoLines, wrapText } from "./ass.js";
import { handEdl } from "./testkit.js";

const HEADER = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "PlayResX: 1080",
  "PlayResY: 1920",
  "WrapStyle: 0",
  "ScaledBorderAndShadow: yes",
  "YCbCr Matrix: TV.709",
  "",
  "[V4+ Styles]",
  "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
].join("\n");

const lines = (text, prefix) => text.split("\n").filter((l) => l.startsWith(prefix));

describe("ASS colours and times", () => {
  it("converts #RRGGBB to &HTTBBGGRR with ASS transparency", () => {
    assert.equal(assColour("#FFFFFF"), "&H00FFFFFF");
    assert.equal(assColour("#FFE14D"), "&H004DE1FF");
    assert.equal(assColour("#000000B3"), "&H4C000000");
    assert.equal(assColour("#00000080"), "&H7F000000");
    assert.equal(assColour("#112233FF"), "&H00332211");
  });

  it("writes inline colour overrides without the alpha byte", () => {
    assert.equal(assInline("#4DFF88"), "&H88FF4D&");
  });

  it("formats times as H:MM:SS.cc rounded to centiseconds", () => {
    assert.equal(assTime(0), "0:00:00.00");
    assert.equal(assTime(61.255), "0:01:01.26");
    assert.equal(assTime(3725.999), "1:02:06.00");
    assert.equal(assTime(-1), "0:00:00.00");
  });

  it("removes braces and backslashes from text", () => {
    assert.equal(assSafe("a{b}c\\d"), "abc/d");
  });
});

describe("buildAss structure", () => {
  const ass = buildAss(handEdl());

  it("writes the exact script header", () => {
    assert.ok(ass.startsWith(`${HEADER}\n`));
  });

  it("writes the subtitle and hook styles exactly", () => {
    assert.deepEqual(lines(ass, "Style:"), [
      "Style: Sub,Arial,84,&H00FFFFFF,&H00FFFFFF,&H00000000,&H4C000000,-1,0,0,0,100,100,0,0,1,6,2,2,160,160,442,1",
      "Style: Hook,Arial,88,&H00111111,&H00111111,&H004DE1FF,&H00000000,-1,0,0,0,100,100,0,0,3,26,0,8,90,90,211,1",
    ]);
  });

  it("starts the events section with the exact format line", () => {
    assert.ok(ass.includes("\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 2,"));
  });

  it("returns null when there is nothing to burn", () => {
    const edl = handEdl();
    edl.subtitles.enabled = false;
    edl.hook.enabled = false;
    assert.equal(buildAss(edl), null);
    const empty = handEdl();
    empty.subtitles.cues = [];
    empty.hook.enabled = false;
    assert.equal(buildAss(empty), null);
  });

  it("counts Dialogue events", () => {
    assert.equal(countAssEvents(ass), 8);
    assert.equal(countAssEvents(null), 0);
  });

  it("never uses the text-drawing filter", () => {
    assert.ok(!/draw[t]ext/i.test(ass));
  });
});

describe("karaoke subtitles", () => {
  const events = lines(buildAss(handEdl()), "Dialogue: 1");

  it("writes one event per word covering up to the next word and the last until the cue end", () => {
    assert.equal(events.length, 7);
    assert.ok(events[0].startsWith("Dialogue: 1,0:00:00.50,0:00:00.80,Sub,,0,0,0,,"));
    assert.ok(events[1].startsWith("Dialogue: 1,0:00:00.80,0:00:01.00,"));
    assert.ok(events[2].startsWith("Dialogue: 1,0:00:01.00,0:00:01.60,"));
  });

  it("pops the first event in and highlights the active word with the active scale", () => {
    assert.equal(
      events[0],
      "Dialogue: 1,0:00:00.50,0:00:00.80,Sub,,0,0,0,,{\\fscx70\\fscy70\\t(0,120,\\fscx100\\fscy100)}{\\1c&H4DE1FF&\\fscx78\\fscy78\\t(0,120,\\fscx112\\fscy112)}THIS{\\r} {\\fscx70\\fscy70\\t(0,120,\\fscx100\\fscy100)}IS\\N{\\1c&H88FF4D&\\fscx81\\fscy81\\t(0,120,\\fscx115\\fscy115)}GREAT{\\r}",
    );
  });

  it("colours an emphasised word with its emphasis colour and scale in every event", () => {
    assert.equal(events[1], "Dialogue: 1,0:00:00.80,0:00:01.00,Sub,,0,0,0,,THIS {\\1c&H4DE1FF&\\fscx112\\fscy112}IS{\\r}\\N{\\1c&H88FF4D&\\fscx115\\fscy115}GREAT{\\r}");
    assert.equal(events[2], "Dialogue: 1,0:00:01.00,0:00:01.60,Sub,,0,0,0,,THIS IS\\N{\\1c&H88FF4D&\\fscx115\\fscy115}GREAT{\\r}");
  });

  it("uses the keyword colour for keywords and reduces the font size of a line that is too wide", () => {
    assert.ok(events[3].includes("{\\fs72}"));
    assert.ok(events[3].includes("{\\1c&H4DE1FF&\\fscx81\\fscy81"));
  });

  it("breaks lines with \\N where the words change line", () => {
    assert.ok(events[0].includes("IS\\N{"));
  });
});

describe("other subtitle effects", () => {
  const withEffect = (effect, tweak = () => {}) => {
    const edl = handEdl();
    edl.subtitles.effect = effect;
    edl.subtitles.cues = [edl.subtitles.cues[0]];
    edl.hook.enabled = false;
    edl.hook.lines = [];
    tweak(edl);
    return lines(buildAss(edl), "Dialogue");
  };

  it("pop: words appear one by one and the newest one pops in", () => {
    assert.deepEqual(withEffect("pop"), [
      "Dialogue: 1,0:00:00.50,0:00:00.80,Sub,,0,0,0,,{\\fscx70\\fscy70\\t(0,120,\\fscx112\\fscy112)\\t(120,200,\\fscx100\\fscy100)}THIS{\\r}",
      "Dialogue: 1,0:00:00.80,0:00:01.00,Sub,,0,0,0,,THIS {\\fscx70\\fscy70\\t(0,120,\\fscx112\\fscy112)\\t(120,200,\\fscx100\\fscy100)}IS{\\r}",
      "Dialogue: 1,0:00:01.00,0:00:01.60,Sub,,0,0,0,,THIS IS\\N{\\1c&H88FF4D&\\fscx70\\fscy70\\t(0,120,\\fscx115\\fscy115)\\t(120,200,\\fscx100\\fscy100)}GREAT{\\r}",
    ]);
  });

  it("pop with no pop-in time uses 100 ms", () => {
    const events = withEffect("pop", (e) => {
      e.subtitles.style.popInMs = 0;
    });
    assert.ok(events[0].includes("\\t(0,100,"));
    assert.ok(events[0].includes("\\t(100,180,"));
  });

  it("fill: one event per cue with a \\kf per word in centiseconds", () => {
    assert.deepEqual(withEffect("fill"), [
      "Dialogue: 1,0:00:00.50,0:00:01.60,Sub,,0,0,0,,{\\fscx70\\fscy70\\t(0,120,\\fscx100\\fscy100)}{\\kf30}THIS {\\kf20}IS\\N{\\kf40\\1c&H88FF4D&\\fscx81\\fscy81\\t(0,120,\\fscx115\\fscy115)}GREAT{\\r}",
    ]);
  });

  it("fill: the sung colour is the highlight and the unsung colour is the primary", () => {
    const edl = handEdl();
    edl.subtitles.effect = "fill";
    const style = lines(buildAss(edl), "Style: Sub")[0];
    assert.ok(style.startsWith("Style: Sub,Arial,84,&H004DE1FF,&H00FFFFFF,"));
  });

  it("line: one event per cue with a short fade", () => {
    const events = withEffect("line", (e) => {
      e.subtitles.style.popInMs = 0;
    });
    assert.deepEqual(events, ["Dialogue: 1,0:00:00.50,0:00:01.60,Sub,,0,0,0,,{\\fad(80,80)}THIS IS\\N{\\1c&H88FF4D&\\fscx115\\fscy115}GREAT{\\r}"]);
  });

  it("box: BorderStyle 3 draws the box in the back colour with padding of at least 12", () => {
    const edl = handEdl();
    edl.subtitles.style.box = true;
    const style = lines(buildAss(edl), "Style: Sub")[0];
    assert.equal(style, "Style: Sub,Arial,84,&H00FFFFFF,&H00FFFFFF,&H4C000000,&H4C000000,-1,0,0,0,100,100,0,0,3,12,0,2,160,160,442,1");
  });

  it("centre subtitles wait for the hook to end", () => {
    const edl = handEdl();
    edl.subtitles.style.alignment = 5;
    edl.subtitles.style.marginV = 0;
    edl.hook.end = 1.2;
    edl.subtitles.effect = "line";
    edl.subtitles.style.popInMs = 0;
    const events = lines(buildAss(edl), "Dialogue: 1");
    assert.ok(events[0].startsWith("Dialogue: 1,0:00:01.20,0:00:01.60,"));
  });
});

describe("hook card", () => {
  const hookLine = (tweak) => {
    const edl = handEdl();
    tweak?.(edl);
    return lines(buildAss(edl), "Dialogue: 2")[0];
  };

  it("bounce: scales up past 100 and settles", () => {
    assert.equal(hookLine(), "Dialogue: 2,0:00:00.00,0:00:02.40,Hook,,0,0,0,,{\\fad(120,200)\\fscx80\\fscy80\\t(0,180,\\fscx104\\fscy104)\\t(180,260,\\fscx100\\fscy100)}STOP\\NSCROLLING");
  });

  it("fade: fades in and out", () => {
    assert.equal(hookLine((e) => (e.hook.style.animation = "fade")), "Dialogue: 2,0:00:00.00,0:00:02.40,Hook,,0,0,0,,{\\fad(250,250)}STOP\\NSCROLLING");
  });

  it("slide: moves down 60 px into place from the top margin", () => {
    assert.equal(
      hookLine((e) => (e.hook.style.animation = "slide")),
      "Dialogue: 2,0:00:00.00,0:00:02.40,Hook,,0,0,0,,{\\fad(150,200)\\move(540,151,540,211,0,220)\\an8}STOP\\NSCROLLING",
    );
  });

  it("plain style draws an outline (BorderStyle 1, outline 5)", () => {
    const edl = handEdl();
    edl.hook.style.boxStyle = "plain";
    assert.ok(lines(buildAss(edl), "Style: Hook")[0].includes(",1,5,0,8,90,90,211,1"));
  });

  it("lowers the font size with \\fs when a line is too wide", () => {
    const line = hookLine((e) => {
      e.hook.lines = ["SUPERCALIFRAGILISTICEXPIALIDOCIOUS"];
    });
    assert.ok(line.includes("{\\fs62}"));
  });

  it("is absent when the hook is off", () => {
    assert.equal(hookLine((e) => (e.hook.enabled = false)), undefined);
  });
});

describe("text fitting", () => {
  it("wraps into the fewest lines that fit, balanced", () => {
    const r = wrapText("STOP POSTING THE SAME VIDEO EVERYWHERE NOW", { fontSize: 88, maxWidthPx: 900, uppercase: true, bold: true, maxLines: 3 });
    assert.deepEqual(r, { lines: ["STOP POSTING", "THE SAME VIDEO", "EVERYWHERE NOW"], fontSize: 88, fits: true });
  });

  it("keeps short text on one line", () => {
    assert.deepEqual(wrapText("HI", { fontSize: 88, maxWidthPx: 900, uppercase: true, bold: true }), { lines: ["HI"], fontSize: 88, fits: true });
  });

  it("lowers the size down to 70 % and then reports that it does not fit", () => {
    const r = wrapText("SUPERCALIFRAGILISTICEXPIALIDOCIOUS", { fontSize: 88, maxWidthPx: 900, uppercase: true, bold: true });
    assert.equal(r.fontSize, 62);
    assert.equal(r.fits, false);
  });

  it("counts the scale only for the longest word of a line", () => {
    const base = lineWidth("ABCDEFGHIJ", 100, { uppercase: true, bold: true });
    const scaled = lineWidth("ABCDEFGHIJ", 100, { uppercase: true, bold: true, scale: 120 });
    assert.ok(Math.abs(scaled / base - 1.2) < 1e-9);
    const twoWords = lineWidth("AB CDEFGHI", 100, { uppercase: true, bold: true, scale: 120 });
    assert.ok(twoWords < lineWidth("AB CDEFGHI", 100, { uppercase: true, bold: true }) * 1.2);
  });

  it("reduces a font size to fit and reports when 70 % is not enough", () => {
    assert.deepEqual(fitFontSize(["SHORT"], { fontSize: 80, maxWidthPx: 800, uppercase: true }), { fontSize: 80, fits: true });
    const r = fitFontSize(["A MUCH LONGER LINE OF TEXT"], { fontSize: 80, maxWidthPx: 800, uppercase: true });
    assert.ok(r.fontSize < 80 && r.fontSize >= 56);
    assert.equal(fitFontSize(["WAY TOO LONG FOR ANY SIZE AT ALL HERE"], { fontSize: 80, maxWidthPx: 400, uppercase: true }).fits, false);
  });

  it("splits words into the most even lines", () => {
    assert.deepEqual(splitIntoLines(["ONE", "TWO", "THREE", "FOUR"], 8, 2), ["ONE TWO", "THREE FOUR"]);
    assert.deepEqual(splitIntoLines(["SHORT"], 3, 2), ["SHORT"]);
    assert.deepEqual(splitIntoLines(["A", "B"], 10, 2), ["A B"]);
  });
});
