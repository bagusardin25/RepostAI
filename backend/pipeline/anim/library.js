// The fixed library an animated short is made from (docs/animated-shorts/PLAN.md). The Director picks only these
// names; backend/anim/page/{toon,scenes}.js draws them. A test checks that every name here has a drawing there.

export const TEMPLATES = ["hook", "explain", "list", "compare", "outro"];
export const CHARACTERS = ["pip", "juno"];
export const POSES = ["stand", "look", "lookDown", "point", "wave", "cheer", "sit", "bow", "think", "shrug"];
export const BACKDROPS = ["studio", "room", "park", "city", "night"];
export const PROPS = ["none", "lightbulb", "phone", "coin", "clock", "heart", "check", "cross", "rocket", "book", "cup", "question", "star"];
export const SHORT_SKILLS = ["clean-default", "hype-reel", "educational-explainer"];
export const PLATFORMS = ["tiktok", "instagram", "x"];
// Music moods: each is one MuseScore track (backend/pipeline/music/score.js); a code-made bed stands in when the
// library has not been rendered on this machine.
export const MUSIC_MOODS = ["calm", "playful", "upbeat", "curious", "chill"];

export const CHARACTER_NOTES = {
  pip: "Pip: small and round, orange hoodie, messy dark hair, big eyes; curious and excitable.",
  juno: "Juno: taller, green jacket, glasses, curly hair bun; calm and knowing.",
};

export const TEMPLATE_NOTES = {
  hook: "first scene: the character walks in, stops, reacts (poses[0], optional poses[1]); the prop pops up beside them with a ? or ! bubble. No on-screen text (the title card is burned on top).",
  explain: "the character acts out up to 3 poses on the backdrop; the prop floats at the right; `text` is an optional short label at the top (max 28 characters).",
  list: "`text` is a header at the top (max 28 characters); 2-4 `items` (icon + label of max 16 characters) appear one by one while the character points at them.",
  compare: "split screen: `left` (label + prop) with the character in poses[0] (default lookDown) against `right` (label + prop) with the partner in poses[1] (default cheer). Labels max 14 characters.",
  outro: "last scene: the character waves, `text` is the follow line at the top (max 28 characters, default 'Follow for more!'), the prop and hearts float up.",
};

export const LIMITS = {
  minTotalSec: 20,
  maxTotalSec: 30,
  minScenes: 4,
  maxScenes: 7,
  minSceneSec: 2,
  maxSceneSec: 8,
  textChars: 28,
  itemChars: 16,
  sideChars: 14,
  titleWords: 7,
  titleChars: 48,
  lineChars: 160,
};

export const FPS = 30;
export const WIDTH = 1080;
export const HEIGHT = 1920;
