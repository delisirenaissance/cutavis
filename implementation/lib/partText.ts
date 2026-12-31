// Part JSON is kept as the user wrote it. JSON.parse → JSON.stringify must be
// avoided: JS objects put integer-like keys ("1", "2", "10") first, in numeric
// order, so points like "3b" / "27a" would be moved behind all plain numbers.

import { rawUserVarValue } from "./userVars";

/** Index just past the JSON value that starts at `i` (an object/array is
 *  matched by brackets, strings respected), or -1. */
function endOfValue(text: string, i: number): number {
  const open = text[i];
  if (open !== "{" && open !== "[") {
    const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    return m ? i + m[0].length : -1;
  }
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (c === '"') {
      for (j++; j < text.length && text[j] !== '"'; j++) if (text[j] === "\\") j++;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return -1;
}

/** [start, end) of the value of `"key":` found at nesting depth 1 of the
 *  object spanning [from, to), or null. */
function memberValue(text: string, from: number, to: number, key: string): [number, number] | null {
  let depth = 0;
  for (let j = from; j < to; j++) {
    const c = text[j];
    if (c === '"') {
      const s0 = j;
      for (j++; j < to && text[j] !== '"'; j++) if (text[j] === "\\") j++;
      if (depth !== 1) continue;
      let name: string;
      try {
        name = JSON.parse(text.slice(s0, j + 1));
      } catch {
        continue;
      }
      const m = /^\s*:\s*/.exec(text.slice(j + 1, to));
      if (!m || name !== key) continue;
      const vs = j + 1 + m[0].length;
      const ve = endOfValue(text, vs);
      return ve > 0 ? [vs, ve] : null;
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
  }
  return null;
}

/**
 * Set one entry of `part_specific_user_definable_variables` directly in the
 * JSON text, leaving everything else (key order, formatting) untouched. The
 * entry may be a plain number or a struct (then its "value" is set).
 * Returns null if the text can't be patched safely (caller falls back).
 */
export function setUserVariableInText(text: string, name: string, value: number): string | null {
  if (!Number.isFinite(value)) return null;
  const root = text.indexOf("{");
  if (root < 0) return null;
  const rootEnd = endOfValue(text, root);
  if (rootEnd < 0) return null;
  const block = memberValue(text, root, rootEnd, "part_specific_user_definable_variables");
  if (!block || text[block[0]] !== "{") return null;
  let target = memberValue(text, block[0], block[1], name);
  if (!target) return null;
  if (text[target[0]] === "{") {
    // Struct: its "value" member (key match is case-insensitive).
    const inner = text.slice(target[0], target[1]);
    const key = /"(value)"\s*:/i.exec(inner)?.[1] ?? "value";
    target = memberValue(text, target[0], target[1], key);
    if (!target || text[target[0]] === "{") return null;
  }
  const out = text.slice(0, target[0]) + String(value) + text.slice(target[1]);
  // Verify: still valid JSON and the value really changed.
  try {
    const parsed = JSON.parse(out);
    return rawUserVarValue(parsed?.part_specific_user_definable_variables?.[name]) === value ? out : null;
  } catch {
    return null;
  }
}

/** Validate part JSON text and return it unchanged (throws if invalid). */
export function checkedPartText(raw: string): string {
  JSON.parse(raw);
  return raw;
}
