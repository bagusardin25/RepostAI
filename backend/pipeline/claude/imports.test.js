import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const backendDir = fileURLToPath(new URL("../..", import.meta.url));
const repoDir = path.dirname(backendDir);

function sourceFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "data") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(full));
    else if (/\.(js|mjs)$/.test(entry.name)) found.push(full);
  }
  return found;
}

const rel = (file) => path.relative(backendDir, file).split(path.sep).join("/");

describe("module boundaries", () => {
  it("imports the Anthropic SDK only in claude/client.js and claude/fake.js", () => {
    const importers = sourceFiles(backendDir)
      .filter((file) => !file.endsWith("imports.test.js"))
      .filter((file) => /from\s+["']@anthropic-ai\/sdk|import\(["']@anthropic-ai\/sdk|require\(["']@anthropic-ai\/sdk/.test(fs.readFileSync(file, "utf8")))
      .map(rel)
      .sort();
    assert.deepEqual(importers, ["pipeline/claude/client.js", "pipeline/claude/fake.js"]);
  });

  // The old agent platform is spelled in pieces so this file does not contain the word it checks for.
  const OLD = ["min", "ds"].join("");
  const OLD_PACKAGE = ["@animocabrands/", OLD, "-client-lib"].join("");

  it("has no trace of the old agent platform package in the backend or package.json", () => {
    const hits = sourceFiles(backendDir)
      .filter((file) => !file.endsWith("imports.test.js"))
      .filter((file) => fs.readFileSync(file, "utf8").includes(OLD_PACKAGE))
      .map(rel);
    assert.deepEqual(hits, []);
    assert.equal(fs.readFileSync(path.join(repoDir, "package.json"), "utf8").includes(OLD_PACKAGE), false);
  });

  it("keeps the old agent files, their route handler and the shim deleted", () => {
    for (const name of [
      "pipeline/mind-turns.js",
      "pipeline/mind-turns.test.js",
      "lib/mind-text.js",
      "pipeline/mind-text.test.js",
      "http/mind.js",
      `pipeline/${OLD}.js`,
    ]) {
      assert.equal(fs.existsSync(path.join(backendDir, name)), false, name);
    }
  });

  it("does not mention the old agent platform anywhere in the backend sources", () => {
    const hits = sourceFiles(backendDir)
      .filter((file) => !file.endsWith("imports.test.js"))
      .filter((file) => fs.readFileSync(file, "utf8").toLowerCase().includes(OLD))
      .map(rel);
    assert.deepEqual(hits, []);
  });
});
