import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = fileURLToPath(new URL("./live-claude-smoke.mjs", import.meta.url));

// A port nothing listens on: if a --dry run ever tried to reach the API it would fail loudly.
function childEnv(extra = {}) {
  const env = { ...process.env, ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ...extra };
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "LIVE_CLAUDE"]) if (!(name in extra)) delete env[name];
  return env;
}

async function smoke(args, extra) {
  try {
    const { stdout, stderr } = await run(process.execPath, [script, ...args], { env: childEnv(extra), timeout: 60_000 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? "") };
  }
}

describe("live-claude-smoke.mjs", () => {
  it("refuses without --live or LIVE_CLAUDE=1 and exits 2", async () => {
    const result = await smoke([]);
    assert.equal(result.code, 2);
    assert.match(result.stdout, /Live Claude smoke test: set LIVE_CLAUDE=1 or pass --live \(this spends API credit\)\./);
  });

  it("asks for the key launcher when --live has no ANTHROPIC_API_KEY, and exits 2 before any request", async () => {
    const result = await smoke(["--live"]);
    assert.equal(result.code, 2);
    assert.match(result.stdout, /ANTHROPIC_API_KEY is not set; run it through the key launcher\./);
    const viaEnv = await smoke([], { LIVE_CLAUDE: "1" });
    assert.equal(viaEnv.code, 2);
    assert.match(viaEnv.stdout, /ANTHROPIC_API_KEY is not set/);
  });

  it("--dry prints the 4 planned calls with their request sizes, without a key or a network", async () => {
    const result = await smoke(["--dry", "--no-frames"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /4 planned calls/);
    for (const name of ["planPack", "writeDrafts", "planEdits", "writeFollowUp"]) {
      assert.match(result.stdout, new RegExp(`${name}\\s+model claude-opus-5-5 .*request \\d+ bytes`));
    }
    assert.match(result.stdout, /effort high/);
    assert.match(result.stdout, /effort low/);
  });

  it("--dry --only limits the planned calls", async () => {
    const result = await smoke(["--dry", "--no-frames", "--only", "planPack,writeFollowUp"]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /2 planned calls/);
    assert.equal(result.stdout.includes("planEdits"), false);
  });

  it("never prints an environment value", async () => {
    const result = await smoke(["--dry", "--no-frames"], { ANTHROPIC_API_KEY: "sk-ant-api03-NOT-A-REAL-KEY" });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout.includes("NOT-A-REAL-KEY"), false);
    assert.equal(result.stderr.includes("NOT-A-REAL-KEY"), false);
  });
});
