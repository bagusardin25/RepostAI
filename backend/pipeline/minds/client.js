import { createMindsClient, parseHumanIdFromBuilderApiKey } from "@animocabrands/minds-client-lib";
import { getSetting, setSetting } from "../../db/client.js";
import { mindPlainText } from "../../lib/mind-text.js";
import { conversationTurn, createAsker, createTurnQueue, HIGH, LOW } from "./turns.js";

// The Minds connection (Animoca Brands Minds, api.build), restored beside Claude. One conversation per server
// (MINDS_CONVERSATION_ALIAS, default "main") with the Mind chosen by MINDS_MIND_ID or the first on the account.
// Every turn goes through one queue (pack plans first), because waitForReply() takes the first Mind message after ours.

export { HIGH, LOW };

let override = null; // a fake client from tests

export function setMindsClientForTests(fake) {
  override = fake;
  askOnce = null;
}

export function conversationAlias(env = process.env) {
  return env.MINDS_CONVERSATION_ALIAS || "main";
}

/** True when a Builder API key is set (or a test injected a client). Never true inside `node --test` otherwise. */
export function mindsConfigured(env = process.env) {
  if (override) return true;
  if (env.NODE_TEST_CONTEXT) return false;
  return Boolean(env.MINDS_BUILDER_API_KEY || env.MINDS_ACCESS_KEY);
}

function apiKey(env = process.env) {
  return env.MINDS_BUILDER_API_KEY || env.MINDS_ACCESS_KEY || "";
}

function client() {
  if (override) return override;
  const builderApiKey = apiKey();
  if (!builderApiKey) throw new Error("MINDS_BUILDER_API_KEY is not set");
  return createMindsClient({ builderApiKey });
}

async function listAccountMinds(mindsClient) {
  const humanId = override ? undefined : parseHumanIdFromBuilderApiKey(apiKey());
  return humanId ? mindsClient.listMinds({ humanId }) : mindsClient.listMinds();
}

async function ensureAlias() {
  const mindsClient = client();
  const list = await listAccountMinds(mindsClient);
  const configuredId = process.env.MINDS_MIND_ID;
  const mindId = configuredId || list[0]?.mindId;
  if (!mindId) throw new Error("No Mind found on this Builder account");
  if (configuredId && !list.some((mind) => mind.mindId === configuredId)) {
    throw new Error(`MINDS_MIND_ID ${configuredId} is not on this Builder account`);
  }
  const mind = list.find((item) => item.mindId === mindId) ?? null;
  if (mind && mind.isEnabled === false) throw new Error("Mind is disabled. Enable it in the Minds Builder console.");
  await mindsClient.ensureConversation(conversationAlias(), mindId);
  return { mindsClient, mindId, name: mind?.name ?? null };
}

let askOnce = null;

function getAsk() {
  askOnce ??= createAsker({
    enqueue: createTurnQueue(),
    turn: async (prompt, options) => {
      const { mindsClient } = await ensureAlias();
      return conversationTurn(mindsClient, conversationAlias(), prompt, options);
    },
    store: {
      get: (key) => getSetting(`mind.answer.${key}`),
      set: (key, text) => setSetting(`mind.answer.${key}`, text),
    },
  });
  return askOnce;
}

/**
 * One conversation turn through the shared queue. `{ priority, timeoutMs, waitMs, accept, reuseSaved }`.
 * Resolves `{ text, saved }` or null when the Mind did not answer in time.
 */
export function askMind(prompt, options = {}) {
  if (!mindsConfigured()) return Promise.reject(new Error("MINDS_BUILDER_API_KEY is not set"));
  return getAsk()(prompt, { priority: LOW, ...options });
}

/** What /api/health and the Director page show. Never throws. */
export async function mindsHealth() {
  if (!mindsConfigured()) return { configured: false, ok: false };
  try {
    const mindsClient = client();
    const list = await listAccountMinds(mindsClient);
    const mindId = process.env.MINDS_MIND_ID || list[0]?.mindId || null;
    const listed = list.find((mind) => mind.mindId === mindId) ?? list[0] ?? null;
    let cognition = null;
    if (mindId) {
      try {
        cognition = (await mindsClient.getCognitionBalance(mindId)).cognition ?? null;
      } catch {
        cognition = null;
      }
    }
    return {
      configured: true,
      ok: Boolean(listed) && listed.isEnabled !== false,
      mindCount: list.length,
      mindId,
      name: listed?.name ?? null,
      isEnabled: listed?.isEnabled !== false,
      cognition,
      alias: conversationAlias(),
    };
  } catch (error) {
    return { configured: true, ok: false, error: error instanceof Error ? error.message.slice(0, 200) : "Minds request failed" };
  }
}

let healthCache = null;

/** mindsHealth() kept for 60 s, so status polls do not call the Minds API every few seconds. */
export async function mindsHealthCached(now = Date.now()) {
  if (healthCache && now - healthCache.at < 60_000 && !override) return healthCache.value;
  const value = await mindsHealth();
  healthCache = { at: now, value };
  return value;
}

/** The Mind conversation, oldest first: `[{ text, fromMind, createdAt }]`. */
export async function mindHistory(limit = 40) {
  if (!mindsConfigured()) return [];
  const { mindsClient } = await ensureAlias();
  const rows = await mindsClient.getHistory(conversationAlias(), { limit });
  return rows
    .slice()
    .reverse()
    .map((row) => ({
      text: mindPlainText(row.messageText ?? row.text ?? ""),
      createdAt: row.createdAt ?? null,
      fromMind: row.senderType === 0 || row.senderType === 2,
    }))
    .filter((row) => row.text.trim().length > 0);
}
