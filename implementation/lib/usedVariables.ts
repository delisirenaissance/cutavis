// Which measurements a pattern actually uses (for the Measurements section).
//
// A measurement counts as used if a name in any formula of a part refers to
// it, directly or through calculated variables (transitively). Formulas are
// every string in a part's local_variables, points (x, y, "x&y" incl. the
// arguments of geo functions), lines (conditions, arc lengths) and circles —
// except the fields that only hold point / line names. Names a part defines
// itself (local or user variables) shadow measurements there.

import type { PartDef } from "./types";
import type { CalculatedVariable } from "./calculatedVariables";

const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/g;
// Fields holding point / line names or keywords, not formulas.
const NAME_FIELDS = new Set(["linePointReferences", "centerPoint", "radiusDefPoint", "circleDirection", "cicleDirection", "lineType"]);

function collectStrings(value: unknown, out: string[]) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) if (!NAME_FIELDS.has(k)) collectStrings(v, out);
  }
}

/** Every identifier used in the part's formulas, minus the names it defines. */
export function namesUsedByPart(part: PartDef): Set<string> {
  const p = part as unknown as Record<string, unknown>;
  const strings: string[] = [];
  for (const key of ["local_variables", "points", "lines", "circles"]) collectStrings(p[key], strings);
  const own = new Set([
    ...Object.keys((p.local_variables as object) ?? {}),
    ...Object.keys((p.part_specific_user_definable_variables as object) ?? {}),
  ]);
  const names = new Set<string>();
  for (const s of strings) for (const m of s.match(IDENT_RE) ?? []) if (!own.has(m)) names.add(m);
  return names;
}

/** The measurement names used by the parts (directly or via calculated
 *  variables), in the order of `measurementNames`. */
export function usedMeasurements(
  parts: PartDef[],
  calculated: CalculatedVariable[],
  measurementNames: string[]
): string[] {
  const calc = new Map(calculated.map((d) => [d.name, d.formula]));
  const used = new Set<string>();
  const queue: string[] = [];
  const add = (n: string) => {
    if (used.has(n)) return;
    used.add(n);
    queue.push(n);
  };
  for (const part of parts) for (const n of namesUsedByPart(part)) add(n);
  // Expand calculated variables (a measurement of the same name wins, as in
  // evaluateCalculated, so it isn't expanded).
  const isMeasurement = new Set(measurementNames);
  while (queue.length) {
    const n = queue.pop()!;
    const f = calc.get(n);
    if (f === undefined || isMeasurement.has(n)) continue;
    for (const m of f.match(IDENT_RE) ?? []) add(m);
  }
  return measurementNames.filter((n) => used.has(n));
}
