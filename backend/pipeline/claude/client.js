import Anthropic from "@anthropic-ai/sdk";
import { betaJSONSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { extractJsonObject } from "../../lib/json.js";
import { claudeConfig } from "./config.js";

// The only production file that imports the Anthropic SDK (spec B.1).

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

let override = null; // a fake from tests
let cached = null;
let recorder = null;
let lastAuthError = null;

/** The last time Claude rejected the credentials, until a call succeeds again (for /api/health). */
export function getLastAuthError() {
  return lastAuthError;
}

export function setClaudeClientForTests(fake) {
  override = fake ?? null;
  cached = null;
}

/** Rows of every call (ok or not) go to this function; director.js wires it to db/director.js. */
export function setCallRecorder(fn) {
  recorder = typeof fn === "function" ? fn : null;
}

export function claudeConfigured(env = process.env) {
  if (override) return true;
  // Set by `node --test` in every test process: the default suite never reaches the API (spec I.1).
  if (env.NODE_TEST_CONTEXT) return false;
  return Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) || env.CLAUDE_ENABLED === "true";
}

export function createClaudeClient(env = process.env) {
  if (env.NODE_TEST_CONTEXT) {
    throw new Error("The real Claude client is blocked inside node --test; inject a fake.");
  }
  // No apiKey argument: the SDK resolves ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / an `ant` profile itself.
  return new Anthropic({ maxRetries: 2, timeout: 600_000 });
}

export function getClaudeClient() {
  return override ?? (cached ??= createClaudeClient());
}

/** Error with a `kind` from spec B.5; `detail` never carries headers or keys. */
export class ClaudeError extends Error {
  constructor(kind, detail = "", extra = {}) {
    super(detail ? `${kind}: ${detail}` : kind);
    this.name = "ClaudeError";
    this.kind = kind;
    this.detail = detail;
    this.stopReason = extra.stopReason ?? null;
    this.category = extra.category ?? null;
    this.status = extra.status ?? null;
  }
}

const STOP_KINDS = {
  refusal: "refusal",
  max_tokens: "max_tokens",
  model_context_window_exceeded: "context",
};

/**
 * Kind of an SDK error, a ClaudeError, or a finished message (stop_reason): not_configured, auth,
 * rate_limit, timeout, connection, bad_request, server, refusal, max_tokens, context, parse, unknown.
 */
export function classifyError(input) {
  if (!input) return "unknown";
  if (input instanceof ClaudeError) return input.kind;
  if (!(input instanceof Error) && typeof input === "object" && "stop_reason" in input) {
    return STOP_KINDS[input.stop_reason] ?? "unknown";
  }
  // APIConnectionError first: in the TypeScript SDK it is a subclass of APIError.
  if (input instanceof Anthropic.APIConnectionTimeoutError) return "timeout";
  if (input instanceof Anthropic.APIUserAbortError) return "timeout";
  if (input instanceof Anthropic.APIConnectionError) return "connection";
  if (input instanceof Anthropic.AuthenticationError) return "auth";
  if (input instanceof Anthropic.PermissionDeniedError) return "auth";
  if (input instanceof Anthropic.PaymentRequiredError) return "auth";
  if (input instanceof Anthropic.RateLimitError) return "rate_limit";
  if (input instanceof Anthropic.BadRequestError) return "bad_request";
  if (input instanceof Anthropic.UnprocessableEntityError) return "bad_request";
  if (input instanceof Anthropic.InternalServerError) return "server";
  if (input instanceof Anthropic.APIError) {
    if (typeof input.status === "number" && input.status >= 500) return "server";
    if (typeof input.status === "number" && input.status >= 400) return "bad_request";
    return "server";
  }
  if (input instanceof SyntaxError) return "parse";
  return "unknown";
}

/** Plain words for a ClaudeError, for notes the creator reads. */
export function describeKind(kind, error = null) {
  switch (kind) {
    case "not_configured":
      return "Claude is not configured";
    case "auth":
      return "Claude rejected the API credentials";
    case "rate_limit":
      return "Claude is rate limited right now";
    case "timeout":
      return "Claude took too long to answer";
    case "connection":
      return "Claude could not be reached";
    case "bad_request":
      return "Claude did not accept the request";
    case "server":
      return "Claude had a server problem";
    case "refusal":
      return error?.category ? `Claude declined this request (${error.category})` : "Claude declined this request";
    case "max_tokens":
      return "Claude's answer was cut off";
    case "context":
      return "The request was too large for Claude";
    case "parse":
      return "Claude's answer could not be read";
    default:
      return "Claude failed";
  }
}

export function redactSecrets(text) {
  return String(text ?? "").replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
}

/** Normalizes anything thrown into a ClaudeError (headers and keys never reach `detail`). */
export function toClaudeError(error) {
  if (error instanceof ClaudeError) return error;
  const kind = classifyError(error);
  const status = error instanceof Anthropic.APIError && typeof error.status === "number" ? error.status : null;
  const apiMessage = error instanceof Anthropic.APIError ? (error.apiMessage ?? null) : null;
  const detail = redactSecrets(apiMessage ?? (error instanceof Error ? error.message : String(error))).slice(0, 300);
  return new ClaudeError(kind, kind === "timeout" ? "no answer in time" : detail, { status });
}

function systemBlocks(system) {
  if (Array.isArray(system)) return system;
  return [{ type: "text", text: String(system), cache_control: { type: "ephemeral" } }];
}

/**
 * The exact params of one Messages call (spec B.2). Pure, so tests and `--dry` can look at it.
 * `system` is a string (one cached block) or an array of text blocks that already carry cache_control.
 */
export function buildRequest(task, { system, messages, schema = null }, env = process.env) {
  const config = claudeConfig(env);
  const taskConfig = config.tasks[task];
  if (!taskConfig) throw new Error(`Unknown Claude task: ${task}`);
  // Only the schema goes to the API. The SDK's own `parse` hook would throw on a cut-off or refused
  // reply before stop_reason can be read, so the reply is parsed below instead.
  const format = schema ? { type: "json_schema", schema: betaJSONSchemaOutputFormat(schema).schema } : null;
  return {
    model: config.model,
    max_tokens: taskConfig.maxTokens,
    thinking: { type: "adaptive" },
    output_config: { effort: taskConfig.effort, ...(format ? { format } : {}) },
    system: systemBlocks(system),
    messages,
    ...(config.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
  };
}

function usageOf(message) {
  const usage = message?.usage ?? {};
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

/** Text of the answer: text blocks after the last fallback switch; thinking blocks are skipped. */
export function messageText(message) {
  const content = Array.isArray(message?.content) ? message.content : [];
  let from = 0;
  content.forEach((block, index) => {
    if (block?.type === "fallback") from = index + 1;
  });
  return content
    .slice(from)
    .filter((block) => block?.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function record(onCall, row) {
  const target = onCall ?? recorder;
  if (!target) return;
  try {
    const result = target(row);
    if (result && typeof result.catch === "function") result.catch(() => {});
  } catch {
    // Usage bookkeeping must never fail a call.
  }
}

async function run(task, request, { structured }) {
  const env = request.env ?? process.env;
  if (!claudeConfigured(env)) throw new ClaudeError("not_configured", "no API key");
  const params = buildRequest(
    task,
    { system: request.system, messages: request.messages, schema: structured ? request.schema : null },
    env,
  );
  const taskConfig = claudeConfig(env).tasks[task];
  const timeout = Math.min(taskConfig.timeoutMs, request.timeoutMs ?? Number.POSITIVE_INFINITY);
  const started = Date.now();
  const row = {
    task,
    model: params.model,
    effort: taskConfig.effort,
    ok: false,
    stopReason: null,
    errorKind: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    ms: 0,
    jobId: request.jobId ?? null,
  };
  try {
    const stream = getClaudeClient().beta.messages.stream(params, { timeout, signal: request.signal ?? undefined });
    const message = await stream.finalMessage();
    row.model = message.model ?? params.model;
    row.stopReason = message.stop_reason ?? null;
    Object.assign(row, usageOf(message));
    const stopKind = STOP_KINDS[message.stop_reason];
    if (stopKind) {
      throw new ClaudeError(stopKind, message.stop_details?.explanation ?? "", {
        stopReason: message.stop_reason,
        category: message.stop_details?.category ?? null,
      });
    }
    const text = messageText(message);
    let data = null;
    if (structured) {
      data = message.parsed_output && typeof message.parsed_output === "object" ? message.parsed_output : null;
      if (!data) {
        try {
          data = extractJsonObject(text);
        } catch (error) {
          throw new ClaudeError("parse", redactSecrets(error.message), { stopReason: message.stop_reason });
        }
      }
    } else if (!text.trim()) {
      throw new ClaudeError("parse", "empty reply", { stopReason: message.stop_reason });
    }
    row.ok = true;
    lastAuthError = null;
    return {
      data,
      text,
      model: row.model,
      stopReason: message.stop_reason ?? null,
      usage: usageOf(message),
      raw: message,
    };
  } catch (error) {
    const wrapped = toClaudeError(error);
    row.errorKind = wrapped.kind;
    if (wrapped.kind === "auth") lastAuthError = { message: describeKind("auth"), status: wrapped.status, at: Date.now() };
    throw wrapped;
  } finally {
    row.ms = Date.now() - started;
    record(request.onCall, row);
  }
}

/**
 * One structured-output call. `request`: { system, messages, schema, jobId?, signal?, timeoutMs?, onCall? }.
 * Resolves { data, text, model, stopReason, usage }; throws ClaudeError (kind per spec B.5).
 */
export function callStructured(task, request) {
  if (!request?.schema) throw new Error("callStructured needs a schema");
  return run(task, request, { structured: true });
}

/** One plain-text call (chat). */
export function callText(task, request) {
  return run(task, request, { structured: false });
}
