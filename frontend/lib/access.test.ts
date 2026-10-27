import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  accessHeaders,
  forgetOwnerKey,
  getOperatorKey,
  getOwnerKey,
  rememberOwnerKey,
  setOperatorKey,
} from "./access";

/** A browser window with working, or blocked, localStorage. */
function fakeWindow({ blocked = false } = {}) {
  const store = new Map<string, string>();
  const events: string[] = [];
  const localStorage = {
    getItem: (key: string) => {
      if (blocked) throw new Error("SecurityError");
      return store.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (blocked) throw new Error("SecurityError");
      store.set(key, value);
    },
    removeItem: (key: string) => {
      if (blocked) throw new Error("SecurityError");
      store.delete(key);
    },
  };
  (globalThis as { window?: unknown }).window = {
    localStorage,
    dispatchEvent: (event: Event) => events.push(event.type),
  };
  return { store, events };
}

describe("access keys", () => {
  beforeEach(() => {
    fakeWindow();
  });

  it("sends the operator key and this pack's owner key, and nothing else", () => {
    assert.deepEqual(accessHeaders("pack-1"), {});
    setOperatorKey("  op-key ");
    rememberOwnerKey("pack-1", "owner-1");
    assert.equal(getOperatorKey(), "op-key");
    assert.deepEqual(accessHeaders("pack-1"), { "X-Operator-Key": "op-key", "X-Owner-Key": "owner-1" });
    assert.deepEqual(accessHeaders("pack-2"), { "X-Operator-Key": "op-key" });
    assert.deepEqual(accessHeaders(), { "X-Operator-Key": "op-key" });
  });

  it("forgets an owner key after the pack is deleted, and the operator key on request", () => {
    rememberOwnerKey("pack-1", "owner-1");
    rememberOwnerKey("pack-2", "owner-2");
    forgetOwnerKey("pack-1");
    assert.equal(getOwnerKey("pack-1"), null);
    assert.equal(getOwnerKey("pack-2"), "owner-2");
    setOperatorKey("op-key");
    setOperatorKey(null);
    assert.equal(getOperatorKey(), null);
  });

  it("ignores a create response without an owner key", () => {
    rememberOwnerKey("pack-1", undefined);
    assert.equal(getOwnerKey("pack-1"), null);
  });

  it("tells the page when a key changes", () => {
    const { events } = fakeWindow();
    setOperatorKey("op-key");
    rememberOwnerKey("pack-1", "owner-1");
    assert.deepEqual(events, ["repostai:access", "repostai:access"]);
  });

  it("keeps working when storage is blocked or holds junk", () => {
    const { store } = fakeWindow();
    store.set("repostai.ownerKeys", "not json");
    assert.equal(getOwnerKey("pack-1"), null);

    fakeWindow({ blocked: true });
    assert.doesNotThrow(() => setOperatorKey("op-key"));
    assert.doesNotThrow(() => rememberOwnerKey("pack-1", "owner-1"));
    assert.equal(getOperatorKey(), null);
    assert.deepEqual(accessHeaders("pack-1"), {});
  });
});
