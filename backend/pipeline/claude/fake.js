import Anthropic from "@anthropic-ai/sdk";

// The SDK's error classes, for tests that need to throw one. client.js and this file are the only importers of the SDK.
export { Anthropic as AnthropicErrors };

// Test double for the Anthropic client (spec I.2). It only implements the one call the Director makes:
// client.beta.messages.stream(params, opts).finalMessage().

export const FAKE_TASK_BY_SCHEMA_TITLE = {
  PackPlan: "planPack",
  Drafts: "writeDrafts",
  EditPlan: "planEdits",
  StyleMemory: "distillStyle",
  FollowUp: "writeFollowUp",
  ShortPlan: "planShort",
};

export const DEFAULT_FAKE_USAGE = Object.freeze({
  input_tokens: 1200,
  output_tokens: 300,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
});

/** The task a request belongs to, read from the schema title the way betaJSONSchemaOutputFormat leaves it. */
export function taskOfParams(params) {
  const format = params?.output_config?.format;
  if (!format) return "chatReply";
  return FAKE_TASK_BY_SCHEMA_TITLE[format.schema?.title] ?? "unknown";
}

function abortError() {
  return new Anthropic.APIUserAbortError();
}

function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function toMessage(result, params, usage, serial) {
  const base = {
    id: `msg_fake_${serial}`,
    type: "message",
    role: "assistant",
    model: params.model,
    stop_reason: "end_turn",
    stop_details: null,
    usage: { ...usage },
  };
  if (typeof result === "string") {
    return { ...base, content: [{ type: "text", text: result }] };
  }
  if (result && typeof result === "object" && "stop_reason" in result) {
    const message = { ...base, ...result, usage: { ...usage, ...(result.usage ?? {}) } };
    if (!message.content) {
      message.content =
        result.parsed_output !== undefined
          ? [{ type: "text", text: JSON.stringify(result.parsed_output) }]
          : [];
    }
    return message;
  }
  return { ...base, content: [{ type: "text", text: JSON.stringify(result) }], parsed_output: result };
}

/**
 * @param {Partial<Record<"planPack"|"writeDrafts"|"planEdits"|"distillStyle"|"writeFollowUp"|"chatReply", Function>>} handlers
 *   each: (params, opts) => object | string | Error | { stop_reason, ... } | Promise of one of those
 * @param {{ usage?: object }} [settings]
 */
export function createFakeClaude(handlers = {}, { usage = DEFAULT_FAKE_USAGE } = {}) {
  const calls = [];
  const options = [];
  let serial = 0;

  function stream(params, opts = {}) {
    calls.push(params);
    options.push(opts);
    const task = taskOfParams(params);
    const handler = handlers[task];
    serial += 1;
    const mine = serial;
    return {
      finalMessage: () =>
        raceAbort(
          (async () => {
            if (typeof handler !== "function") {
              throw new Error(`Fake Claude has no handler for ${task}`);
            }
            const result = await handler(params, opts);
            if (result instanceof Error) throw result;
            return toMessage(result, params, usage, mine);
          })(),
          opts.signal,
        ),
    };
  }

  return { calls, options, beta: { messages: { stream } } };
}
