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

  it("has no trace of the Minds client library in the backend or package.json", () => {
    const hits = sourceFiles(backendDir)
      .filter((file) => !file.endsWith("imports.test.js"))
      .filter((file) => fs.readFileSync(file, "utf8").includes("minds-client-lib"))
      .map(rel);
    assert.deepEqual(hits, []);
    assert.equal(fs.readFileSync(path.join(repoDir, "package.json"), "utf8").includes("minds-client-lib"), false);
  });

  it("keeps the Minds files deleted", () => {
    for (const name of ["pipeline/mind-turns.js", "pipeline/mind-turns.test.js", "lib/mind-text.js", "pipeline/mind-text.test.js"]) {
      assert.equal(fs.existsSync(path.join(backendDir, name)), false, name);
    }
  });

  it("keeps the Minds shim free of the package, the turn queue and the HTML unwrapper", () => {
    const shim = fs.readFileSync(path.join(backendDir, "pipeline/minds.js"), "utf8");
    assert.equal(/minds-client-lib|mind-turns|mind-text/.test(shim.replace(/\/\/.*$/gm, "")), false);
  });
});
