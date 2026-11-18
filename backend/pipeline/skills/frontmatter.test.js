import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseFrontmatter, serializeFrontmatter } from "./frontmatter.js";

const sample = [
  "---",
  "id: punchy-talking-head",
  "name: Punchy talking head",
  "description: Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.",
  "version: 1.0.0",
  "tags: [talking-head, fast, karaoke]",
  "bestFor: [talking_head, vlog]",
  "---",
  "## When to use",
  "",
  "One person to camera.",
  "",
].join("\n");

describe("parseFrontmatter", () => {
  it("reads scalars, lists and the body", () => {
    const { meta, body, errors } = parseFrontmatter(sample);
    assert.deepEqual(errors, []);
    assert.equal(meta.id, "punchy-talking-head");
    assert.equal(meta.name, "Punchy talking head");
    assert.equal(meta.description, "Fast jump cuts, punch-in zooms and karaoke captions for one person talking to camera.");
    assert.equal(meta.version, "1.0.0");
    assert.deepEqual(meta.tags, ["talking-head", "fast", "karaoke"]);
    assert.deepEqual(meta.bestFor, ["talking_head", "vlog"]);
    assert.equal(body, "## When to use\n\nOne person to camera.");
  });

  it("splits only on the first colon, so values may contain colons", () => {
    const { meta, errors } = parseFrontmatter("---\nid: a-b\ndescription: Cuts: fast ones. Time 1:30\n---\nbody");
    assert.deepEqual(errors, []);
    assert.equal(meta.description, "Cuts: fast ones. Time 1:30");
  });

  it("strips one pair of single or double quotes", () => {
    const { meta } = parseFrontmatter("---\nname: \"Quoted name\"\ndescription: 'single quoted'\nversion: \"1.0.0\"\n---\n");
    assert.equal(meta.name, "Quoted name");
    assert.equal(meta.description, "single quoted");
    assert.equal(meta.version, "1.0.0");
  });

  it("does not strip mismatched or lone quotes", () => {
    const { meta } = parseFrontmatter("---\na: \"open\nb: it's\nc: 'x\"\n---\n");
    assert.equal(meta.a, '"open');
    assert.equal(meta.b, "it's");
    assert.equal(meta.c, "'x\"");
  });

  it("trims list items, strips their quotes, keeps quoted commas and reads an empty list", () => {
    const { meta, errors } = parseFrontmatter('---\ntags: [ a ,  "b, c" , \'d\' ]\nbestFor: []\n---\n');
    assert.deepEqual(errors, []);
    assert.deepEqual(meta.tags, ["a", "b, c", "d"]);
    assert.deepEqual(meta.bestFor, []);
  });

  it("keeps unknown keys in meta", () => {
    const { meta, errors } = parseFrontmatter("---\nid: x1\nauthor: Someone\ncolour-hint: teal\n---\n");
    assert.deepEqual(errors, []);
    assert.equal(meta.author, "Someone");
    assert.equal(meta["colour-hint"], "teal");
  });

  it("ignores blank lines in the header and accepts CRLF and a BOM", () => {
    const { meta, body, errors } = parseFrontmatter("﻿---\r\nid: abc\r\n\r\nname: A B\r\n---\r\n## Hi\r\ntext\r\n");
    assert.deepEqual(errors, []);
    assert.equal(meta.id, "abc");
    assert.equal(meta.name, "A B");
    assert.equal(body, "## Hi\ntext");
  });

  it("allows an empty value", () => {
    const { meta, errors } = parseFrontmatter("---\nid:\n---\n");
    assert.deepEqual(errors, []);
    assert.equal(meta.id, "");
  });

  it("a body line that is --- after the header stays in the body", () => {
    const { body } = parseFrontmatter("---\nid: abc\n---\nline one\n---\nline two\n");
    assert.equal(body, "line one\n---\nline two");
  });

  it("errors: no opening ---", () => {
    const { errors, meta } = parseFrontmatter("id: x\n---\nbody");
    assert.equal(errors.length, 1);
    assert.match(errors[0], /line 1: the file must start with a --- line/);
    assert.deepEqual(meta, {});
  });

  it("errors: no closing ---", () => {
    const { errors } = parseFrontmatter("---\nid: x\nname: y\n");
    assert.deepEqual(errors, ["frontmatter is not closed: no second --- line"]);
  });

  it("errors: a line without a colon names its line number", () => {
    const { errors, meta } = parseFrontmatter("---\nid: x\njust some words\nname: y\n---\n");
    assert.deepEqual(errors, ['line 3: expected "key: value"']);
    assert.equal(meta.name, "y");
  });

  it("errors: invalid and duplicate keys, unclosed list", () => {
    const { errors } = parseFrontmatter("---\n1bad: x\nid: a\nid: b\ntags: [a, b\nmy key: z\n---\n");
    assert.equal(errors.length, 4);
    assert.match(errors[0], /line 2: invalid key "1bad"/);
    assert.match(errors[1], /line 4: key "id" appears twice/);
    assert.match(errors[2], /line 5: list is missing its closing \]/);
    assert.match(errors[3], /line 6: invalid key "my key"/);
  });

  it("errors: empty input and non-text input", () => {
    assert.equal(parseFrontmatter("").errors.length, 1);
    assert.equal(parseFrontmatter(undefined).errors.length, 1);
  });
});

describe("serializeFrontmatter", () => {
  it("writes known keys first in a fixed order, then the rest", () => {
    const text = serializeFrontmatter(
      { extra: "e", bestFor: ["vlog"], version: "1.0.0", id: "abc", description: "d", tags: ["a", "b"], name: "N" },
      "## When to use\ntext",
    );
    assert.equal(
      text,
      "---\nid: abc\nname: N\ndescription: d\nversion: 1.0.0\ntags: [a, b]\nbestFor: [vlog]\nextra: e\n---\n## When to use\ntext\n",
    );
  });

  it("round-trips what parseFrontmatter produces", () => {
    const first = parseFrontmatter(sample);
    const again = parseFrontmatter(serializeFrontmatter(first.meta, first.body));
    assert.deepEqual(again.errors, []);
    assert.deepEqual(again.meta, first.meta);
    assert.equal(again.body, first.body);
  });

  it("quotes values the parser would otherwise change", () => {
    const meta = { id: "abc", name: "[Bracketed] name", description: 'He said "hi"', tags: ["a, b", "[x]", ""] };
    const text = serializeFrontmatter(meta, "body");
    const again = parseFrontmatter(text);
    assert.deepEqual(again.errors, []);
    assert.equal(again.meta.name, "[Bracketed] name");
    assert.equal(again.meta.description, 'He said "hi"');
    assert.deepEqual(again.meta.tags, ["a, b", "[x]"]);
  });

  it("folds newlines in a value to one space so the header stays line-based", () => {
    const text = serializeFrontmatter({ id: "abc", description: "one\ntwo\r\nthree" }, "");
    const again = parseFrontmatter(text);
    assert.deepEqual(again.errors, []);
    assert.equal(again.meta.description, "one two three");
  });

  it("skips null and undefined values, normalises the body, and rejects a bad key", () => {
    const text = serializeFrontmatter({ id: "abc", gone: null, alsoGone: undefined }, "\n\nbody\n\n\n");
    assert.equal(text, "---\nid: abc\n---\nbody\n");
    assert.throws(() => serializeFrontmatter({ "bad key": "x" }, ""), /Invalid frontmatter key/);
  });
});
