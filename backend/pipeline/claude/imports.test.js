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

  // Minds (Animoca Brands) is a supported Director provider again: its client library stays inside pipeline/minds/.
  it("imports the Minds client library only in minds/client.js, and package.json lists it", () => {
    const importers = sourceFiles(backendDir)
      .filter((file) => !file.endsWith("imports.test.js"))
      .filter((file) => /from\s+["']@animocabrands\/minds-client-lib/.test(fs.readFileSync(file, "utf8")))
      .map(rel)
      .sort();
    assert.deepEqual(importers, ["pipeline/minds/client.js"]);
    assert.ok(JSON.parse(fs.readFileSync(path.join(repoDir, "package.json"), "utf8")).dependencies["@animocabrands/minds-client-lib"]);
  });

  it("keeps the old pre-Director agent files and their route handler deleted (Minds now lives in pipeline/minds/)", () => {
    for (const name of ["pipeline/mind-turns.js", "pipeline/minds.js", "http/mind.js"]) {
      assert.equal(fs.existsSync(path.join(backendDir, name)), false, name);
    }
    for (const name of ["pipeline/minds/client.js", "pipeline/minds/tasks.js", "pipeline/minds/turns.js", "lib/mind-text.js"]) {
      assert.equal(fs.existsSync(path.join(backendDir, name)), true, name);
    }
  });
});
