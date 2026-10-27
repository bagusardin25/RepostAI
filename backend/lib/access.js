import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isPreviewRequest } from "./sandbox.js";

// RepostAI has no sign-in yet, so every visitor shares one desk and one Mind. Two keys keep the
// actions that change that shared state out of strangers' hands:
// - the operator key (OPERATOR_KEY on the server) for talking to the Mind, changing its skills
//   and rules, and channel watch;
// - an owner key per pack, handed only to the browser that created it, for deleting that pack.

export const OPERATOR_HEADER = "x-operator-key";
export const OWNER_HEADER = "x-owner-key";
export const OPERATOR_ONLY = "Only the RepostAI operator can do this.";

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function sameSecret(given, expected) {
  if (!given || !expected) return false;
  // Hashing first gives both sides the same length, which timingSafeEqual needs.
  return timingSafeEqual(Buffer.from(sha256(given), "hex"), Buffer.from(sha256(expected), "hex"));
}

/** True when OPERATOR_KEY is set, so operator actions need it. */
export function operatorKeyRequired() {
  return Boolean(process.env.OPERATOR_KEY?.trim());
}

/**
 * The request carries the operator key. With no OPERATOR_KEY set, local development allows
 * everything and production allows nothing.
 */
export function isOperator(request) {
  const expected = process.env.OPERATOR_KEY?.trim();
  if (!expected) return process.env.NODE_ENV !== "production";
  return sameSecret(request.headers.get(OPERATOR_HEADER)?.trim(), expected);
}

/** A new owner key for a pack, and the hash the database keeps. */
export function newOwnerKey() {
  const key = randomBytes(24).toString("base64url");
  return { key, hash: sha256(key) };
}

export function ownsJob(request, job) {
  const key = request.headers.get(OWNER_HEADER)?.trim();
  const stored = String(job?.ownerKeyHash ?? "");
  if (!key || !/^[0-9a-f]{64}$/.test(stored)) return false;
  return timingSafeEqual(Buffer.from(sha256(key), "hex"), Buffer.from(stored, "hex"));
}

/**
 * Who may delete a pack: the operator, the browser that created it, or a pull request preview
 * deleting one of its own test packs (the TestSprite suite deletes the packs it starts).
 */
export function canDeleteJob(request, job) {
  return isOperator(request) || ownsJob(request, job) || (Boolean(job?.sandbox) && isPreviewRequest(request));
}
