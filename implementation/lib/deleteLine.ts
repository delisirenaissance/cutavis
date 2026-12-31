// Delete a line from a piece (`deleteLine` pattern edit).
//
// A piece stores one cubic per path key. A circle-arc line is drawn as several
// keys (`L2`, `L2#2`, …), and so may a line split into fragments. Deleting a
// line therefore removes the picked key together with every key of the SAME
// line kind (name without `#n` / `~…`) that is connected to it end to end —
// the whole arc, but not an unrelated fragment of the same source line
// elsewhere on the piece (e.g. `L12` and `L12#2` on two sides of a dart).

import type { GeometryResult } from "./geometry";
import { parsePathBezier, type Bezier } from "./split";

const JOIN_TOL = 1e-3; // cm

/** Kind of a line key: `L12#2` / `L12~x` → `L12`. */
export function lineKindOf(name: string): string {
  return name.split("#")[0].split("~")[0];
}

/** The keys deleted together with `line` (incl. `line`); [] if it's absent. */
export function lineDeleteGroup(g: GeometryResult, line: string): string[] {
  if (!(line in g.paths)) return [];
  const kind = lineKindOf(line);
  const beziers = new Map<string, Bezier>();
  for (const k of Object.keys(g.paths)) {
    if (lineKindOf(k) !== kind) continue;
    const b = parsePathBezier(g.paths[k]);
    if (b) beziers.set(k, b);
  }
  const start = beziers.get(line);
  if (!start) return [line];
  const close = (a: { x: number; y: number }, b: { x: number; y: number }) =>
    Math.hypot(a.x - b.x, a.y - b.y) < JOIN_TOL;
  const touches = (a: Bezier, b: Bezier) =>
    [a[0], a[3]].some((p) => close(p, b[0]) || close(p, b[3]));

  const group = new Set([line]);
  const queue = [line];
  while (queue.length) {
    const cur = beziers.get(queue.pop()!)!;
    for (const [k, b] of beziers) {
      if (!group.has(k) && touches(cur, b)) {
        group.add(k);
        queue.push(k);
      }
    }
  }
  return [...group];
}

/** The piece without `line` (and its connected same-kind keys), or null if the
 *  piece has no such line (the edit is then skipped). */
export function deleteLineFromGeometry(g: GeometryResult, line: string): GeometryResult | null {
  const keys = lineDeleteGroup(g, line);
  if (keys.length === 0) return null;
  const drop = new Set(keys);
  const without = <T,>(rec: Record<string, T> | undefined): Record<string, T> | undefined =>
    rec && Object.fromEntries(Object.entries(rec).filter(([k]) => !drop.has(k)));
  return {
    ...g,
    paths: without(g.paths)!,
    lineTypes: without(g.lineTypes)!,
    ...(g.lineSpecs ? { lineSpecs: without(g.lineSpecs) } : {}),
  };
}
