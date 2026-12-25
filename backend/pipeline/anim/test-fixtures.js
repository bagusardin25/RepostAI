// A Claude-shaped short plan (short-plan.schema.json) for tests: valid against the schema, 6 scenes, every template.
const side = (label = "", prop = "none") => ({ label, prop });
const scene = (over) => ({
  template: "explain", line: "", seconds: 4, character: "pip", partner: "none", backdrop: "studio", poses: ["point"],
  prop: "none", text: "", items: [], left: side(), right: side(), ...over,
});

export const SAMPLE_SHORT_PLAN = {
  title: "Why cats push things off tables",
  titleCard: "Your cat is running experiments",
  skillId: "hype-reel",
  music: "curious",
  scenes: [
    scene({ template: "hook", line: "Your cat is not being rude. It is running an experiment.", seconds: 3.5, poses: ["look", "shrug"], prop: "question" }),
    scene({ line: "Cats test things with their paws to learn how they move.", character: "juno", backdrop: "room", poses: ["think", "point"], prop: "lightbulb", text: "Paw science" }),
    scene({ template: "list", line: "Three reasons: curiosity, boredom, and your attention.", backdrop: "park", text: "Why they do it", items: [{ icon: "lightbulb", label: "Curiosity" }, { icon: "clock", label: "Boredom" }, { icon: "heart", label: "Your attention" }] }),
    scene({ template: "compare", line: "A glass on the edge is a toy. A glass in the middle is safe.", character: "juno", partner: "pip", backdrop: "city", poses: ["lookDown", "cheer"], left: side("On the edge", "cross"), right: side("In the middle", "check") }),
    scene({ line: "So give them a toy to bat around instead.", backdrop: "night", poses: ["cheer"], prop: "star" }),
    scene({ template: "outro", line: "Follow for more strange animal facts!", character: "juno", backdrop: "studio", poses: ["wave"], prop: "heart", text: "Follow for more!" }),
  ],
  post: {
    tiktok: { caption: "Your cat is doing science, not crimes", hashtags: ["#cats", "#catfacts", "#animation"] },
    instagram: { caption: "Why do cats push things off tables? It is curiosity. Does yours do it?", hashtags: ["#cats", "#catsofinstagram", "#animation"] },
    x: { caption: "Your cat is not rude. It is running experiments.", hashtags: ["#cats", "#catfacts", "#animation"] },
  },
};
