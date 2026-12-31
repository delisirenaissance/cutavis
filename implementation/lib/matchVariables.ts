// Match variables and part types.
//
// A line may carry `"definingMatchVariable": "necklineLengthFront"`: the
// (arc) length of that line, as drawn in the part's base geometry, becomes the
// value of the match variable. A part listing `"used_match_variables"` is only
// rendered when every one of them is defined by another loaded part; the
// values are then available in its formulas by name.
//
// `"part_type"` (e.g. ["collar"]) and `"can_be_combined_with_types"` (also
// accepted: `can_be_combined_with_part_types`) drive the "Add collar" shop
// above the plot.

import type { GeometryResult } from "./geometry";
import type { PartDef } from "./types";
import { bezierAt, parsePathBezier } from "./split";
import { lineKindOf } from "./deleteLine";

/** A string or a list of strings → trimmed, non-empty strings. */
function stringList(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  return raw.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean);
}

function field(part: unknown, ...keys: string[]): unknown {
  if (!part || typeof part !== "object") return undefined;
  const obj = part as Record<string, unknown>;
  for (const k of keys) if (k in obj) return obj[k];
  return undefined;
}

export function partTypesOf(part: PartDef | unknown): string[] {
  return stringList(field(part, "part_type", "part_types"));
}

export function combinableTypesOf(part: PartDef | unknown): string[] {
  return stringList(
    field(part, "can_be_combined_with_types", "can_be_combined_with_part_types", "can_be_combined_with")
  );
}

export function usedMatchVariablesOf(part: PartDef | unknown): string[] {
  return stringList(field(part, "used_match_variables"));
}

/** Match variable → the name of the line defining it (first one wins). */
export function definedMatchLines(part: PartDef | unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = field(part, "lines");
  if (!lines || typeof lines !== "object") return out;
  for (const [name, def] of Object.entries(lines as Record<string, unknown>)) {
    const v = field(def, "definingMatchVariable");
    if (typeof v === "string" && v.trim() && !(v.trim() in out)) out[v.trim()] = name;
  }
  return out;
}

/** Arc length of one cubic path "M … C …" (sampled; exact for straight lines). */
export function pathLength(d: string | undefined): number | null {
  const b = parsePathBezier(d);
  if (!b) return null;
  const N = 256;
  let len = 0;
  let prev = bezierAt(b, 0);
  for (let i = 1; i <= N; i++) {
    const p = bezierAt(b, i / N);
    len += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return len;
}

/** Values of the match variables a part defines, measured on its geometry.
 *  A line that isn't drawn (condition false, error) defines nothing. Circle
 *  arcs (`L2`, `L2#2`, …) count as one line. */
export function matchValuesFromGeometry(part: PartDef | unknown, g: GeometryResult): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [variable, line] of Object.entries(definedMatchLines(part))) {
    let total = 0;
    let found = false;
    for (const [key, d] of Object.entries(g.paths)) {
      if (lineKindOf(key) !== line) continue;
      const l = pathLength(d);
      if (l == null || !Number.isFinite(l)) continue;
      total += l;
      found = true;
    }
    if (found) out[variable] = total;
  }
  return out;
}

/** The used match variables that `available` does not provide. */
export function missingMatchVariables(part: PartDef | unknown, available: Record<string, number>): string[] {
  return usedMatchVariablesOf(part).filter((v) => !(v in available));
}

/** Metadata of a part file, as served by /api/part-info. */
export interface PartInfo {
  /** The part's "name" (display title), if any. */
  title?: string;
  partTypes: string[];
  combinableTypes: string[];
  usedMatchVariables: string[];
  /** Match variables the part's lines define. */
  definedMatchVariables: string[];
  /** Set when the file doesn't parse. */
  error?: string;
}

export function partInfoOf(part: PartDef | unknown): PartInfo {
  const title = field(part, "name");
  return {
    ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
    partTypes: partTypesOf(part),
    combinableTypes: combinableTypesOf(part),
    usedMatchVariables: usedMatchVariablesOf(part),
    definedMatchVariables: Object.keys(definedMatchLines(part)),
  };
}

/** What changed in a part's types between two JSON texts (unparsable text =
 *  no types). Used after saving a part to update the "Add <type>" shop. */
export interface PartTypeChange {
  addedTypes: string[];
  removedTypes: string[];
  addedCombinable: string[];
  removedCombinable: string[];
}

export function partTypeChange(oldText: string, newText: string): PartTypeChange | null {
  const parse = (t: string): unknown => {
    try {
      return JSON.parse(t);
    } catch {
      return null;
    }
  };
  const o = parse(oldText), n = parse(newText);
  const diff = (a: string[], b: string[]) => b.filter((x) => !a.includes(x));
  const [ot, nt, oc, nc] = [partTypesOf(o), partTypesOf(n), combinableTypesOf(o), combinableTypesOf(n)];
  const ch: PartTypeChange = {
    addedTypes: diff(ot, nt),
    removedTypes: diff(nt, ot),
    addedCombinable: diff(oc, nc),
    removedCombinable: diff(nc, oc),
  };
  return Object.values(ch).some((l) => l.length) ? ch : null;
}

/** One line for the save message, e.g. `front: part type +collar; combinable with +skirt −top`. */
export function describePartTypeChange(file: string, ch: PartTypeChange): string {
  const fmt = (add: string[], rem: string[]) => [...add.map((t) => `+${t}`), ...rem.map((t) => `−${t}`)].join(" ");
  const bits: string[] = [];
  if (ch.addedTypes.length || ch.removedTypes.length) bits.push(`part type ${fmt(ch.addedTypes, ch.removedTypes)}`);
  if (ch.addedCombinable.length || ch.removedCombinable.length)
    bits.push(`combinable with ${fmt(ch.addedCombinable, ch.removedCombinable)}`);
  return `${file}: ${bits.join("; ")}`;
}
