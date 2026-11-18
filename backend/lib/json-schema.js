// Small JSON Schema validator (spec §C.3). No dependencies.
//
// validate(schema, value) -> { ok, errors }
// Each error is "<json pointer>: <keyword> <detail>", e.g. "/clips/0/startSec: minimum 0".
// The root pointer is "", so a root error starts with ": ".
//
// Supported keywords: type (string or array), enum, const, required, properties,
// additionalProperties (false or a schema), items, minItems, maxItems, minimum, maximum,
// minLength, maxLength, pattern, anyOf, $ref to "#/$defs/<name>", $defs.
// Anything else (title, description, $schema, $id, format, default, ...) is ignored.

const MAX_ERRORS = 200;
const regexCache = new Map();

function escapePointer(key) {
  return String(key).replace(/~/g, "~0").replace(/\//g, "~1");
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function matchesType(type, value) {
  switch (type) {
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    default:
      return false;
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b) || a === null || typeof a !== "object") return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((key) => key in b && deepEqual(a[key], b[key]));
}

function show(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text !== undefined && text.length > 60 ? `${text.slice(0, 57)}...` : String(text);
}

function regexFor(pattern) {
  let re = regexCache.get(pattern);
  if (!re) {
    re = new RegExp(pattern, "u");
    regexCache.set(pattern, re);
  }
  return re;
}

function resolveRef(root, ref) {
  const match = /^#\/\$defs\/([^/]+)$/.exec(String(ref));
  const target = match && root?.$defs?.[match[1]];
  if (!target || typeof target !== "object") {
    throw new Error(`Unsupported or unknown $ref: ${ref}`);
  }
  return target;
}

function check(root, schema, value, pointer, errors) {
  if (schema === true || schema === undefined || schema === null) return;
  if (schema === false) {
    errors.push(`${pointer}: schema false`);
    return;
  }
  if (errors.length >= MAX_ERRORS) return;
  const fail = (keyword, detail) => errors.push(`${pointer}: ${keyword}${detail === undefined ? "" : ` ${detail}`}`);

  if (schema.$ref !== undefined) check(root, resolveRef(root, schema.$ref), value, pointer, errors);

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(type, value))) {
      fail("type", `${types.join("|")} (got ${typeOf(value)})`);
      return;
    }
  }
  if (schema.const !== undefined && !deepEqual(schema.const, value)) fail("const", show(schema.const));
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => deepEqual(option, value))) {
    fail("enum", schema.enum.map(show).join("|"));
  }

  if (Array.isArray(schema.anyOf)) {
    let best = null;
    let matched = false;
    for (const branch of schema.anyOf) {
      const branchErrors = [];
      check(root, branch, value, pointer, branchErrors);
      if (branchErrors.length === 0) {
        matched = true;
        break;
      }
      if (!best || branchErrors.length < best.length) best = branchErrors;
    }
    if (!matched) fail("anyOf", `no alternative matched (closest: ${best?.[0]?.slice(pointer.length + 2) ?? "none"})`);
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && [...value].length < schema.minLength) fail("minLength", schema.minLength);
    if (typeof schema.maxLength === "number" && [...value].length > schema.maxLength) fail("maxLength", schema.maxLength);
    if (typeof schema.pattern === "string" && !regexFor(schema.pattern).test(value)) fail("pattern", schema.pattern);
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) fail("minimum", schema.minimum);
    if (typeof schema.maximum === "number" && value > schema.maximum) fail("maximum", schema.maximum);
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) fail("minItems", schema.minItems);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) fail("maxItems", schema.maxItems);
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, index) => check(root, schema.items, item, `${pointer}/${index}`, errors));
    }
  }

  if (matchesType("object", value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key) || value[key] === undefined) fail("required", key);
      }
    }
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const [key, sub] of Object.entries(properties)) {
      if (Object.hasOwn(value, key) && value[key] !== undefined) {
        check(root, sub, value[key], `${pointer}/${escapePointer(key)}`, errors);
      }
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (Object.hasOwn(properties, key) || value[key] === undefined) continue;
        if (schema.additionalProperties === false) fail("additionalProperties", key);
        else check(root, schema.additionalProperties, value[key], `${pointer}/${escapePointer(key)}`, errors);
      }
    }
  }
}

export function validate(schema, value) {
  const errors = [];
  check(schema, schema, value, "", errors);
  return { ok: errors.length === 0, errors };
}
