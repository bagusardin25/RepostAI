// Keys this browser holds. RepostAI has no sign-in yet: the operator key unlocks the actions
// that change the shared Mind and channel watch, and an owner key per pack lets the browser
// that started a pack delete it. Both live in localStorage, which can be missing or blocked
// (private windows, blocked site data), so every access is guarded.

const OPERATOR_KEY = "repostai.operatorKey";
const OWNER_KEYS = "repostai.ownerKeys";
export const ACCESS_EVENT = "repostai:access";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the key lasts until the page reloads, which is the best we can do.
  }
}

function notify() {
  try {
    window.dispatchEvent(new Event(ACCESS_EVENT));
  } catch {
    // Not in a browser.
  }
}

export function getOperatorKey(): string | null {
  if (typeof window === "undefined") return null;
  return read(OPERATOR_KEY);
}

export function setOperatorKey(key: string | null) {
  write(OPERATOR_KEY, key?.trim() ? key.trim() : null);
  notify();
}

function ownerKeys(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(read(OWNER_KEYS) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function getOwnerKey(jobId: string): string | null {
  return ownerKeys()[jobId] ?? null;
}

export function rememberOwnerKey(jobId: string, key: string | undefined) {
  if (!key) return;
  write(OWNER_KEYS, JSON.stringify({ ...ownerKeys(), [jobId]: key }));
  notify();
}

export function forgetOwnerKey(jobId: string) {
  const keys = ownerKeys();
  if (!(jobId in keys)) return;
  delete keys[jobId];
  write(OWNER_KEYS, JSON.stringify(keys));
  notify();
}

/** Headers for a request that may need the operator key or this pack's owner key. */
export function accessHeaders(jobId?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const operator = getOperatorKey();
  if (operator) headers["X-Operator-Key"] = operator;
  const owner = jobId ? getOwnerKey(jobId) : null;
  if (owner) headers["X-Owner-Key"] = owner;
  return headers;
}
