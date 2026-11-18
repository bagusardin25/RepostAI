import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AnthropicErrors as Anthropic, createFakeClaude } from "./fake.js";
import {
  buildRequest,
  callStructured,
  callText,
  claudeConfigured,
  ClaudeError,
  classifyError,
  createClaudeClient,
  FALLBACK_BETA,
  getClaudeClient,
  messageText,
  setCallRecorder,
  setClaudeClientForTests,
  toClaudeError,
} from "./client.js";

afterEach(() => {
  setClaudeClientForTests(null);
  setCallRecorder(null);
});

const SCHEMA = {
  title: "FollowUp",
  type: "object",
  additionalProperties: false,
  required: ["reminder", "nextMove"],
  properties: { reminder: { type: "string" }, nextMove: { type: "string" } },
};
const ANSWER = { reminder: "Used your short-hook style.", nextMove: "Review the three clips." };
const MESSAGES = [{ role: "user", content: "hello" }];

function apiError(Class, status, message = "boom") {
  return new Class(status, { type: "error", error: { type: "x", message } }, message, new Headers());
}

describe("buildRequest", () => {
  it("builds the params of spec B.2 for a structured task", () => {
    const params = buildRequest("planPack", { system: "frozen", messages: MESSAGES, schema: SCHEMA }, {});
    assert.equal(params.model, "claude-opus-5-5");
    assert.equal(params.max_tokens, 32000);
    assert.deepEqual(params.thinking, { type: "adaptive" });
    assert.equal(params.output_config.effort, "high");
    assert.equal(params.output_config.format.type, "json_schema");
    assert.equal(params.output_config.format.schema.title, "FollowUp");
    assert.equal(typeof params.output_config.format.parse, "undefined");
    assert.deepEqual(params.system, [{ type: "text", text: "frozen", cache_control: { type: "ephemeral" } }]);
    assert.equal(params.messages, MESSAGES);
  });

  it("sends the server-side fallback beta by default and drops it with CLAUDE_FALLBACKS=off", () => {
    const on = buildRequest("planEdits", { system: "s", messages: MESSAGES, schema: SCHEMA }, {});
    assert.deepEqual(on.betas, [FALLBACK_BETA]);
    assert.equal(on.fallbacks, "default");
    const off = buildRequest("planEdits", { system: "s", messages: MESSAGES, schema: SCHEMA }, { CLAUDE_FALLBACKS: "off" });
    assert.equal("betas" in off, false);
    assert.equal("fallbacks" in off, false);
  });

  it("omits the format for a text task and uses the task effort", () => {
    const params = buildRequest("chatReply", { system: "s", messages: MESSAGES }, { CLAUDE_EFFORT_CHAT: "low" });
    assert.equal("format" in params.output_config, false);
    assert.equal(params.output_config.effort, "low");
    assert.equal(params.max_tokens, 8000);
  });

  it("keeps system blocks that already carry cache_control and adds none of its own", () => {
    const system = [{ type: "text", text: "a", cache_control: { type: "ephemeral" } }, { type: "text", text: "b" }];
    const params = buildRequest("planPack", { system, messages: MESSAGES, schema: SCHEMA }, {});
    assert.equal(params.system, system);
  });

  it("uses CLAUDE_MODEL", () => {
    assert.equal(buildRequest("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }, { CLAUDE_MODEL: "claude-sonnet-5-5" }).model, "claude-sonnet-5-5");
  });

  it("rejects an unknown task", () => {
    assert.throws(() => buildRequest("nope", { system: "s", messages: MESSAGES }), /Unknown Claude task/);
  });
});

describe("callStructured", () => {
  it("reads parsed_output when the message has it", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ANSWER }));
    const result = await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA });
    assert.deepEqual(result.data, ANSWER);
    assert.equal(result.stopReason, "end_turn");
    assert.deepEqual(result.usage, { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, cacheCreationTokens: 0 });
  });

  it("falls back to the JSON in the text blocks, skipping thinking blocks", async () => {
    setClaudeClientForTests(
      createFakeClaude({
        writeFollowUp: () => ({
          stop_reason: "end_turn",
          content: [
            { type: "thinking", thinking: "", signature: "x" },
            { type: "text", text: "```json\n" + JSON.stringify(ANSWER) + "\n```" },
          ],
        }),
      }),
    );
    const result = await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA });
    assert.deepEqual(result.data, ANSWER);
  });

  it("ignores text from a declined attempt that came before a fallback block", async () => {
    setClaudeClientForTests(
      createFakeClaude({
        writeFollowUp: () => ({
          stop_reason: "end_turn",
          content: [
            { type: "text", text: '{"reminder":"partial' },
            { type: "fallback", from: { model: "a" }, to: { model: "b" } },
            { type: "text", text: JSON.stringify(ANSWER) },
          ],
        }),
      }),
    );
    const result = await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA });
    assert.deepEqual(result.data, ANSWER);
  });

  it("reports the served model, which can differ from the requested one", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ({ stop_reason: "end_turn", model: "claude-opus-4-8", parsed_output: ANSWER }) }));
    const result = await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA });
    assert.equal(result.model, "claude-opus-4-8");
  });

  it("maps a refusal to kind refusal and keeps the category", async () => {
    setClaudeClientForTests(
      createFakeClaude({ writeFollowUp: () => ({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "x" }, content: [] }) }),
    );
    await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }), (error) => {
      assert.equal(error.kind, "refusal");
      assert.equal(error.category, "cyber");
      return true;
    });
  });

  it("maps max_tokens and model_context_window_exceeded", async () => {
    for (const [stop, kind] of [["max_tokens", "max_tokens"], ["model_context_window_exceeded", "context"]]) {
      setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ({ stop_reason: stop, content: [{ type: "text", text: '{"remin' }] }) }));
      await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }), (error) => error.kind === kind);
    }
  });

  it("maps unreadable JSON to kind parse", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => "I could not do that." }));
    await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }), (error) => error.kind === "parse");
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => "{ nope }" }));
    await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }), (error) => error.kind === "parse");
  });

  it("needs a schema", () => {
    assert.throws(() => callStructured("writeFollowUp", { system: "s", messages: MESSAGES }), /schema/);
  });

  it("passes the timeout (the smaller of the task cap and the caller's) and the signal to the SDK", async () => {
    const fake = createFakeClaude({ writeFollowUp: () => ANSWER });
    setClaudeClientForTests(fake);
    const controller = new AbortController();
    await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA, signal: controller.signal, timeoutMs: 5000 });
    assert.equal(fake.options[0].timeout, 5000);
    assert.equal(fake.options[0].signal, controller.signal);
    await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA, timeoutMs: 999_999_999 });
    assert.equal(fake.options[1].timeout, 60_000);
  });

  it("turns an aborted signal into kind timeout", async () => {
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => new Promise(() => {}) }));
    const controller = new AbortController();
    const pending = callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA, signal: controller.signal });
    setTimeout(() => controller.abort(), 5);
    await assert.rejects(pending, (error) => error.kind === "timeout");
  });
});

describe("callText", () => {
  it("returns the text of a reply with no schema", async () => {
    const fake = createFakeClaude({ chatReply: () => "Hello there." });
    setClaudeClientForTests(fake);
    const result = await callText("chatReply", { system: "s", messages: MESSAGES });
    assert.equal(result.text, "Hello there.");
    assert.equal("format" in fake.calls[0].output_config, false);
  });

  it("treats an empty reply as parse", async () => {
    setClaudeClientForTests(createFakeClaude({ chatReply: () => ({ stop_reason: "end_turn", content: [] }) }));
    await assert.rejects(callText("chatReply", { system: "s", messages: MESSAGES }), (error) => error.kind === "parse");
  });
});

describe("usage rows", () => {
  it("records an ok call with its tokens, served model and job id", async () => {
    const rows = [];
    setCallRecorder((row) => rows.push(row));
    setClaudeClientForTests(
      createFakeClaude({ writeFollowUp: () => ({ stop_reason: "end_turn", model: "claude-opus-5-5", parsed_output: ANSWER, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 } }) }),
    );
    await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA, jobId: "job-1" });
    assert.equal(rows.length, 1);
    assert.deepEqual(
      { ...rows[0], ms: 0 },
      { task: "writeFollowUp", model: "claude-opus-5-5", effort: "low", ok: true, stopReason: "end_turn", errorKind: null, inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheCreationTokens: 40, ms: 0, jobId: "job-1" },
    );
  });

  it("records a failed call with its error kind", async () => {
    const rows = [];
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => apiError(Anthropic.RateLimitError, 429) }));
    await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA, onCall: (row) => rows.push(row) }));
    assert.equal(rows[0].ok, false);
    assert.equal(rows[0].errorKind, "rate_limit");
  });

  it("never lets a failing recorder break the call", async () => {
    setCallRecorder(() => {
      throw new Error("db is down");
    });
    setClaudeClientForTests(createFakeClaude({ writeFollowUp: () => ANSWER }));
    assert.deepEqual((await callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA })).data, ANSWER);
  });
});

describe("classifyError", () => {
  it("maps every SDK error class to its kind", () => {
    const cases = [
      [apiError(Anthropic.AuthenticationError, 401), "auth"],
      [apiError(Anthropic.PermissionDeniedError, 403), "auth"],
      [apiError(Anthropic.PaymentRequiredError, 402), "auth"],
      [apiError(Anthropic.RateLimitError, 429), "rate_limit"],
      [apiError(Anthropic.BadRequestError, 400), "bad_request"],
      [apiError(Anthropic.UnprocessableEntityError, 422), "bad_request"],
      [apiError(Anthropic.NotFoundError, 404), "bad_request"],
      [apiError(Anthropic.InternalServerError, 500), "server"],
      [apiError(Anthropic.OverloadedError, 529), "server"],
      [apiError(Anthropic.ServiceUnavailableError, 503), "server"],
    ];
    for (const [error, kind] of cases) assert.equal(classifyError(error), kind, error.constructor.name);
  });

  it("checks APIConnectionTimeoutError and APIConnectionError before APIError", () => {
    assert.equal(classifyError(new Anthropic.APIConnectionTimeoutError()), "timeout");
    assert.equal(classifyError(new Anthropic.APIConnectionError({ message: "down" })), "connection");
    assert.equal(classifyError(new Anthropic.APIUserAbortError()), "timeout");
  });

  it("maps finished messages by stop_reason", () => {
    assert.equal(classifyError({ stop_reason: "refusal" }), "refusal");
    assert.equal(classifyError({ stop_reason: "max_tokens" }), "max_tokens");
    assert.equal(classifyError({ stop_reason: "model_context_window_exceeded" }), "context");
    assert.equal(classifyError({ stop_reason: "end_turn" }), "unknown");
  });

  it("keeps a ClaudeError's own kind and maps a SyntaxError to parse", () => {
    assert.equal(classifyError(new ClaudeError("not_configured")), "not_configured");
    assert.equal(classifyError(new SyntaxError("x")), "parse");
    assert.equal(classifyError(new Error("x")), "unknown");
    assert.equal(classifyError(null), "unknown");
  });
});

describe("toClaudeError", () => {
  it("keeps the status, drops headers and redacts keys", () => {
    const error = apiError(Anthropic.AuthenticationError, 401, "invalid x-api-key sk-ant-api03-SECRET_123");
    const wrapped = toClaudeError(error);
    assert.equal(wrapped.kind, "auth");
    assert.equal(wrapped.status, 401);
    assert.equal(wrapped.detail.includes("SECRET"), false);
    assert.equal(JSON.stringify(wrapped).includes("headers"), false);
  });

  it("returns a ClaudeError unchanged", () => {
    const error = new ClaudeError("refusal", "x");
    assert.equal(toClaudeError(error), error);
  });
});

describe("messageText", () => {
  it("joins text blocks and ignores everything else", () => {
    assert.equal(messageText({ content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "a" }, { type: "text", text: "b" }] }), "ab");
    assert.equal(messageText({ content: undefined }), "");
  });
});

describe("test-context guard", () => {
  it("is not configured inside node --test unless a fake is injected", () => {
    assert.equal(claudeConfigured({ NODE_TEST_CONTEXT: "child-v8", ANTHROPIC_API_KEY: "x" }), false);
    assert.equal(claudeConfigured(), false, "this very process runs under node --test");
    setClaudeClientForTests(createFakeClaude({}));
    assert.equal(claudeConfigured(), true);
  });

  it("is configured by a key, a token or CLAUDE_ENABLED outside tests", () => {
    assert.equal(claudeConfigured({ ANTHROPIC_API_KEY: "k" }), true);
    assert.equal(claudeConfigured({ ANTHROPIC_AUTH_TOKEN: "t" }), true);
    assert.equal(claudeConfigured({ CLAUDE_ENABLED: "true" }), true);
    assert.equal(claudeConfigured({}), false);
  });

  it("refuses to build the real client inside node --test", () => {
    assert.throws(() => createClaudeClient({ NODE_TEST_CONTEXT: "child-v8" }), /blocked inside node --test/);
    assert.throws(() => getClaudeClient(), /blocked inside node --test/);
  });

  it("answers not_configured without a client", async () => {
    await assert.rejects(callStructured("writeFollowUp", { system: "s", messages: MESSAGES, schema: SCHEMA }), (error) => error.kind === "not_configured");
  });
});
