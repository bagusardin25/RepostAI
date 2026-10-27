import { OPERATOR_ONLY, isOperator } from "../lib/access.js";
import { json } from "../lib/http.js";
import {
  conversationAlias,
  equipBazaarSkill,
  getMindDesk,
  getMindHistory,
  mindsConfigured,
  seedMindTenets,
  sendMindMessage,
} from "../pipeline/minds.js";

/** The Mind desk without its email, wallet, Telegram bot, or the people in its circle. */
export function publicMindDesk(desk) {
  return {
    ...desk,
    mind: desk.mind
      ? { ...desk.mind, email: null, walletAddress: null, telegramBotId: null }
      : desk.mind,
    circle: [],
    circleCount: Array.isArray(desk.circle) ? desk.circle.length : 0,
  };
}

export async function GET(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "") || "/";

  if (path.endsWith("/history")) {
    if (!mindsConfigured()) return json({ alias: conversationAlias(), messages: [] });
    const limit = Number(url.searchParams.get("limit") || 40);
    const messages = await getMindHistory(Number.isFinite(limit) ? limit : 40);
    return json({ alias: conversationAlias(), messages });
  }

  const desk = await getMindDesk();
  return json(isOperator(request) ? desk : publicMindDesk(desk));
}

// Every POST here changes the one Mind all visitors share: its conversation, skills, or rules.
export async function POST(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/$/, "") || "/";

  if (!isOperator(request)) return json({ error: OPERATOR_ONLY }, 403);

  if (path.endsWith("/tenets")) {
    try {
      const result = await seedMindTenets();
      return json(result, 202);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not seed tenets" }, 400);
    }
  }

  if (path.endsWith("/skills")) {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const result = await equipBazaarSkill(body.skillId);
      return json({ ok: true, result });
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not equip skill" }, 400);
    }
  }

  if (path.endsWith("/messages")) {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const result = await sendMindMessage(body.text ?? body.messageText);
      return json(result, 202);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : "Could not send message" }, 400);
    }
  }

  return json({ error: "Not found" }, 404);
}
