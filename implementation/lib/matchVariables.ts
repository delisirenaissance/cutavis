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
  /** Match points it needs (f:isMatchPoint, pinned_to_matchpoint) / defines. */
  usedMatchPoints: string[];
  definedMatchPoints: string[];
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
    usedMatchPoints: usedMatchPointsOf(part),
    definedMatchPoints: Object.keys(definedMatchPointNames(part)),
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

// ── Match points ──────────────────────────────────────────────────────────────
// A point with `"isMatchPoint": "centerFrontNeck"` makes its position a match
// point. Another part places a point there with
// `"x&y": "f:isMatchPoint(centerFrontNeck)"`, and `"pinned_to_matchpoint":
// "centerFrontNeck"` pins that part to the part defining it.

const IS_MATCH_POINT_RE = /^\s*f:isMatchPoint\(\s*["']?([^"')]+?)["']?\s*\)\s*$/;

/** Match point name → the point defining it (first one wins). */
export function definedMatchPointNames(part: PartDef | unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const points = field(part, "points");
  if (!points || typeof points !== "object") return out;
  for (const [name, def] of Object.entries(points as Record<string, unknown>)) {
    const v = field(def, "isMatchPoint");
    if (typeof v === "string" && v.trim() && !(v.trim() in out)) out[v.trim()] = name;
  }
  return out;
}

export function pinnedToMatchPointOf(part: PartDef | unknown): string | null {
  const v = field(part, "pinned_to_matchpoint");
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** Match points a part needs: f:isMatchPoint(...) arguments + its pin. */
export function usedMatchPointsOf(part: PartDef | unknown): string[] {
  const out = new Set<string>();
  const points = field(part, "points");
  if (points && typeof points === "object") {
    for (const def of Object.values(points as Record<string, unknown>)) {
      const xy = field(def, "x&y");
      const m = typeof xy === "string" ? IS_MATCH_POINT_RE.exec(xy) : null;
      if (m) out.add(m[1].trim());
    }
  }
  const pin = pinnedToMatchPointOf(part);
  if (pin) out.add(pin);
  return [...out];
}

/** Positions of the match points a part defines, from its geometry. */
export function matchPointsFromGeometry(
  part: PartDef | unknown,
  g: GeometryResult
): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  for (const [mp, point] of Object.entries(definedMatchPointNames(part))) {
    const p = g.points[point];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) out[mp] = { x: p.x, y: p.y };
  }
  return out;
}

/** Everything a part needs from other parts (match variables + points). */
export function matchNeedsOf(part: PartDef | unknown): string[] {
  return [...new Set([...usedMatchVariablesOf(part), ...usedMatchPointsOf(part)])];
}

/** Everything a part provides (match variables + points). */
export function matchProvidesOf(part: PartDef | unknown): string[] {
  return [...new Set([...Object.keys(definedMatchLines(part)), ...Object.keys(definedMatchPointNames(part))])];
}

/** Why a part that could not be evaluated is missing its match names:
 *  a circular dependency between loaded parts (an error), waiting for a part
 *  that is itself blocked, or simply not defined by any loaded part.
 *  `pending`: file → part of the parts left unevaluated; `all`: every
 *  loaded part (file → part). */
export function explainBlocked(
  file: string,
  missing: string[],
  pending: Record<string, PartDef | unknown>,
  all: Record<string, PartDef | unknown>
): { error: boolean; message: string } {
  const definersOf = (name: string, among: Record<string, PartDef | unknown>) =>
    Object.keys(among).filter((f) => f !== file && matchProvidesOf(among[f]).includes(name));
  // Edges between pending parts: A → B if A misses a name B provides.
  const edges = (f: string): { to: string; name: string }[] => {
    const need = matchNeedsOf(pending[f]);
    const out: { to: string; name: string }[] = [];
    for (const g of Object.keys(pending)) {
      if (g === f) continue;
      const prov = matchProvidesOf(pending[g]);
      for (const n of need) if (prov.includes(n)) out.push({ to: g, name: n });
    }
    return out;
  };
  // A path from `file` back to itself → circular dependency.
  const seen = new Set<string>();
  const findCycle = (cur: string, path: { from: string; to: string; name: string }[]): typeof path | null => {
    for (const e of edges(cur)) {
      const step = [...path, { from: cur, to: e.to, name: e.name }];
      if (e.to === file) return step;
      if (seen.has(e.to)) continue;
      seen.add(e.to);
      const c = findCycle(e.to, step);
      if (c) return c;
    }
    return null;
  };
  const cycle = findCycle(file, []);
  if (cycle) {
    return {
      error: true,
      message:
        "circular match dependency: " +
        cycle.map((s) => `“${s.from}” uses ${s.name} from “${s.to}”`).join(", ") +
        ". A part that defines a match point/variable must not use one defined by a part that depends on it.",
    };
  }
  const notDefined = missing.filter((n) => definersOf(n, all).length === 0);
  const waiting = missing.filter((n) => definersOf(n, all).length > 0);
  const bits: string[] = [];
  if (notDefined.length) bits.push(`it needs ${notDefined.join(", ")}, which no loaded part defines`);
  if (waiting.length)
    bits.push(
      `${waiting.map((n) => `${n} (from “${definersOf(n, all).join("” / “")}”)`).join(", ")} could not be evaluated`
    );
  return { error: false, message: bits.join("; ") };
}

export interface MatchedPart<P> {
  file: string;
  part: P | null;
  base: GeometryResult | null;
  /** Match names it needs that were not available (→ not evaluated). */
  missingMatch: string[];
  blocked: { error: boolean; message: string } | null;
  /** "pinned_to_matchpoint": the file defining that match point. */
  pinnedTo?: string;
}

/** Evaluate the loaded parts in dependency order: a part is evaluated once
 *  every match variable / match point it needs is defined by an already
 *  evaluated part (rounds, so chains work in any file order). Parts left over
 *  are explained by `explainBlocked` (circular dependency = error).
 *  `evaluate(part, matchValues, matchPoints)` does the actual evaluation. */
export function evaluateMatchedParts<P extends PartDef>(
  parsed: { file: string; part: P | null }[],
  evaluate: (part: P, matchValues: Record<string, number>, matchPoints: Record<string, { x: number; y: number }>) => GeometryResult
): {
  entries: MatchedPart<P>[];
  matchValues: Record<string, number>;
  matchPoints: Record<string, { x: number; y: number }>;
} {
  const matchValues: Record<string, number> = {};
  const matchPoints: Record<string, { x: number; y: number }> = {};
  const matchPointOwner: Record<string, string> = {};
  const missingOf = (part: P) => matchNeedsOf(part).filter((n) => !(n in matchValues) && !(n in matchPoints));
  const bases: (GeometryResult | undefined)[] = parsed.map(() => undefined);
  for (let progress = true; progress; ) {
    progress = false;
    parsed.forEach((p, i) => {
      if (bases[i] || !p.part || missingOf(p.part).length) return;
      const base = evaluate(p.part, matchValues, matchPoints);
      bases[i] = base;
      for (const [k, v] of Object.entries(matchValuesFromGeometry(p.part, base)))
        if (!(k in matchValues)) matchValues[k] = v;
      for (const [k, v] of Object.entries(matchPointsFromGeometry(p.part, base)))
        if (!(k in matchPoints)) {
          matchPoints[k] = v;
          matchPointOwner[k] = p.file;
        }
      progress = true;
    });
  }
  const pending: Record<string, P> = {};
  const all: Record<string, P> = {};
  parsed.forEach((p, i) => {
    if (!p.part) return;
    all[p.file] = p.part;
    if (!bases[i]) pending[p.file] = p.part;
  });
  const entries = parsed.map((p, i): MatchedPart<P> => {
    const missingMatch = p.part && !bases[i] ? missingOf(p.part) : [];
    const blocked = missingMatch.length ? explainBlocked(p.file, missingMatch, pending, all) : null;
    const pinName = p.part && bases[i] ? pinnedToMatchPointOf(p.part) : null;
    const pinHost = pinName ? matchPointOwner[pinName] : undefined;
    return {
      file: p.file,
      part: p.part,
      base: bases[i] ?? null,
      missingMatch,
      blocked,
      ...(pinHost && pinHost !== p.file ? { pinnedTo: pinHost } : {}),
    };
  });
  return { entries, matchValues, matchPoints };
}
