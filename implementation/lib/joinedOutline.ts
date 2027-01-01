// Seam allowance of JOINED parts: a part pinned via "pinned_to_matchpoint"
// (e.g. a button placket on the centre front) forms ONE outline with its host.
// Each part alone may be open (the placket lacks the edge along the front; the
// front's centre-front line may no longer be a seam) — the allowance of such
// an open outline came out missing or doubled. So the seam/hem lines of the
// host and its joined parts are combined, dangling ends pruned, and the outer
// face traced: one allowance polygon for the combination, drawn with the host.

import type { GeometryResult } from "./geometry";
import type { PartPiece } from "./edits";
import { boundarySegments, extractOuterBoundary, parsePathBezier, type BoundarySeg, type Vec2 } from "./split";
import { seamAllowanceOutline } from "./allowance";

const SEP = "::";

/** Host id → ids of the pieces joined to it (transitively; host first). */
export function joinedGroups(pieces: PartPiece[]): Map<string, string[]> {
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const rootOf = (id: string): string => {
    let cur = id;
    for (let guard = 0; guard < 100; guard++) {
      const p = byId.get(cur);
      if (!p?.joined || !p.pinnedTo || !byId.has(p.pinnedTo)) return cur;
      cur = p.pinnedTo;
    }
    return cur;
  };
  const groups = new Map<string, string[]>();
  for (const p of pieces) {
    const root = rootOf(p.id);
    if (root === p.id) continue;
    if (!groups.has(root)) groups.set(root, [root]);
    groups.get(root)!.push(p.id);
  }
  return groups;
}

/** One geometry holding the lines of several pieces (keys `<id>::<line>`),
 *  with seam/hem lines that end in a dangling vertex dropped repeatedly, so
 *  only closed structures remain for the outer-face walk. */
export function combinedGeometry(geoms: { id: string; g: GeometryResult }[]): GeometryResult {
  const paths: Record<string, string> = {};
  const lineTypes: Record<string, string | undefined> = {};
  const lineSpecs: NonNullable<GeometryResult["lineSpecs"]> = {};
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const { id, g } of geoms) {
    for (const [k, d] of Object.entries(g.paths)) {
      const key = `${id}${SEP}${k}`;
      paths[key] = d;
      lineTypes[key] = g.lineTypes[k];
      const spec = g.lineSpecs?.[k];
      if (spec) lineSpecs[key] = spec;
    }
    if (g.bbox) {
      minX = Math.min(minX, g.bbox.minX); minY = Math.min(minY, g.bbox.minY);
      maxX = Math.max(maxX, g.bbox.maxX); maxY = Math.max(maxY, g.bbox.maxY);
    }
  }

  // Prune outline lines with a free end (degree 1), until none is left.
  const tol = 1e-4 * Math.max(1, maxX - minX, maxY - minY);
  const keyOf = (p: Vec2) => `${Math.round(p.x / tol)},${Math.round(p.y / tol)}`;
  const ends = new Map<string, [string, string]>();
  for (const [k, d] of Object.entries(paths)) {
    if (lineTypes[k] !== "seam" && lineTypes[k] !== "hem") continue;
    const b = parsePathBezier(d);
    if (b) ends.set(k, [keyOf(b[0]), keyOf(b[3])]);
  }
  for (let changed = true; changed; ) {
    changed = false;
    const degree = new Map<string, number>();
    for (const [a, b] of ends.values()) {
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    for (const [k, [a, b]] of [...ends.entries()]) {
      if (a !== b && ((degree.get(a) ?? 0) < 2 || (degree.get(b) ?? 0) < 2)) {
        ends.delete(k);
        lineTypes[k] = "aux"; // out of the outline (this geometry is never drawn)
        changed = true;
      }
    }
  }

  return {
    points: {},
    paths,
    lineTypes,
    localValues: {},
    bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
    errors: {},
    lineSpecs,
  };
}

/** Seam-allowance polygon per piece id. A joined combination gets one
 *  polygon (on its host id) from the combined outline; its other members get
 *  none. If the combination has no closed outline, every member falls back
 *  to its own. */
export function allowanceOutlines(pieces: PartPiece[]): Record<string, Vec2[]> {
  const out: Record<string, Vec2[]> = {};
  const groups = joinedGroups(pieces);
  const handled = new Set<string>();
  const byId = new Map(pieces.map((p) => [p.id, p]));
  for (const [host, ids] of groups) {
    let poly: Vec2[] | null = null;
    try {
      poly = seamAllowanceOutline(combinedGeometry(ids.map((id) => ({ id, g: byId.get(id)!.geometry }))));
    } catch {
      poly = null;
    }
    if (!poly) continue; // fall back to the members' own outlines
    out[host] = poly;
    for (const id of ids) handled.add(id);
  }
  for (const p of pieces) {
    if (handled.has(p.id)) continue;
    try {
      const poly = seamAllowanceOutline(p.geometry);
      if (poly) out[p.id] = poly;
    } catch {
      // no allowance
    }
  }
  return out;
}

/** The piece's outer outline for hover / click areas. If its own outline is
 *  open — e.g. a part joined via pinned_to_matchpoint whose centre-front line
 *  is no longer a seam: the outer walk then runs out and back along the same
 *  lines (each line twice) and an even-odd fill covers only stray loops like a
 *  diamond dart — the main chain of its seam/hem lines (the connected
 *  component with the longest chord sum) is closed by a straight line between
 *  its two free ends. Null if that doesn't give a closed outline either.
 *  Only for interaction; the seam allowance never uses the closing line. */
export function interactionOutline(g: GeometryResult): BoundarySeg[] | null {
  const segs = boundarySegments(g);
  const proper = (loop: BoundarySeg[]) => new Set(loop.map((s) => s.line)).size === loop.length;
  const ob = extractOuterBoundary(segs);
  if (ob.ok && proper(ob.loop)) return ob.loop;

  const key = (p: Vec2) => `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)}`;
  // Connected components (union-find over the end-point keys).
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  for (const s of segs) {
    for (const k of [key(s.bezier[0]), key(s.bezier[3])]) if (!parent.has(k)) parent.set(k, k);
    parent.set(find(key(s.bezier[0])), find(key(s.bezier[3])));
  }
  const comps = new Map<string, BoundarySeg[]>();
  for (const s of segs) {
    const r = find(key(s.bezier[0]));
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r)!.push(s);
  }
  const chord = (s: BoundarySeg) => Math.hypot(s.bezier[3].x - s.bezier[0].x, s.bezier[3].y - s.bezier[0].y);
  const main = [...comps.values()].sort(
    (a, b) => b.reduce((t, s) => t + chord(s), 0) - a.reduce((t, s) => t + chord(s), 0)
  )[0];
  if (!main) return null;
  // Its free ends (degree 1).
  const degree = new Map<string, { n: number; p: Vec2 }>();
  for (const s of main)
    for (const p of [s.bezier[0], s.bezier[3]]) {
      const d = degree.get(key(p)) ?? { n: 0, p };
      d.n++;
      degree.set(key(p), d);
    }
  const free = [...degree.values()].filter((d) => d.n === 1).map((d) => d.p);
  if (free.length !== 2) return null;
  const [a, b] = free;
  const closing: BoundarySeg = { line: "~close", bezier: [a, a, b, b] };
  const ob2 = extractOuterBoundary([...main, closing]);
  return ob2.ok && proper(ob2.loop) ? ob2.loop : null;
}
