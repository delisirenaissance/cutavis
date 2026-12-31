// Move a point of a piece (`movePoint` pattern edit).
//
// Movable points are the start / end points of VISIBLE (non-aux) lines. A
// point is identified by one such line and which end (`at: {line, end}`), so
// it is found again on replay. Moving it moves the end of EVERY line ending
// there (aux lines too, so nothing comes apart) together with that end's
// neighbouring control point (a curve keeps its shape there; a straight
// [A,A,B,B] line stays straight), and any named point sitting on it.
//
// The offset (dx, dy) is stored as dragged, plus the width / height of every
// visible line attached to the point at that moment (`ref`). On replay:
//   ratioX = max over the attached lines of (current width / stored width),
//   ratioY likewise with heights (lines of ~zero extent don't count; none → 1),
//   mode "relative"  → (dx·ratioX, dy·ratioY)   (fully relative, the default)
//        "relativeX" → (dx·ratioX, dy)          (horizontally relative)
//        "relativeY" → (dx, dy·ratioY)          (vertically relative)
//        "absolute"  → (dx, dy)
// E.g. one attached line grows to 130 % of its width, the other to 105 %:
// the horizontal offset grows to 130 %.

import type { GeometryResult } from "./geometry";
import { bezierAt, bezierToPath, parsePathBezier, type Bezier, type Vec2 } from "./split";

export type MovePointMode = "relative" | "relativeX" | "relativeY" | "absolute";

export const MOVE_POINT_MODES: { value: MovePointMode; label: string }[] = [
  { value: "relative", label: "fully relative" },
  { value: "relativeX", label: "horizontally relative" },
  { value: "relativeY", label: "vertically relative" },
  { value: "absolute", label: "absolute" },
];

export interface MovePointEdit {
  type: "movePoint";
  part: string;
  /** The point: start (0) or end (1) of this line. */
  at: { line: string; end: 0 | 1 };
  dx: number;
  dy: number;
  mode: MovePointMode;
  /** Extents of the attached visible lines when the point was moved. */
  ref: { line: string; w: number; h: number }[];
}

const TOL = 1e-4; // cm: ends closer than this are the same point
const MIN_EXTENT = 1e-3; // cm: lines narrower/flatter than this don't scale

const near = (a: Vec2, b: Vec2) => Math.abs(a.x - b.x) < TOL && Math.abs(a.y - b.y) < TOL;
const isAux = (g: GeometryResult, line: string) => g.lineTypes[line] === "aux";

/** Width / height of a line (its curve sampled). */
export function lineExtent(bz: Bezier): { w: number; h: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i <= 24; i++) {
    const p = bezierAt(bz, i / 24);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { w: maxX - minX, h: maxY - minY };
}

/** The point an anchor names, or null if the line is missing. */
export function pointOf(g: GeometryResult, at: { line: string; end: 0 | 1 }): Vec2 | null {
  const bz = parsePathBezier(g.paths[at.line]);
  return bz ? { ...(at.end === 0 ? bz[0] : bz[3]) } : null;
}

/** Visible (non-aux) lines with an end at `p`, with their current extent. */
export function attachedLines(g: GeometryResult, p: Vec2): { line: string; w: number; h: number }[] {
  const out: { line: string; w: number; h: number }[] = [];
  for (const [line, d] of Object.entries(g.paths)) {
    if (isAux(g, line)) continue;
    const bz = parsePathBezier(d);
    if (bz && (near(bz[0], p) || near(bz[3], p))) out.push({ line, ...lineExtent(bz) });
  }
  return out;
}

/** The movable points of a piece: one entry per distinct end point of a
 *  visible line, anchored on the first such line. */
export function movablePoints(g: GeometryResult): { at: { line: string; end: 0 | 1 }; point: Vec2 }[] {
  const out: { at: { line: string; end: 0 | 1 }; point: Vec2 }[] = [];
  for (const [line, d] of Object.entries(g.paths)) {
    if (isAux(g, line)) continue;
    const bz = parsePathBezier(d);
    if (!bz) continue;
    for (const end of [0, 1] as const) {
      const p = end === 0 ? bz[0] : bz[3];
      if (!out.some((o) => near(o.point, p))) out.push({ at: { line, end }, point: { ...p } });
    }
  }
  return out;
}

/** The offset to apply on replay (see the header for the rules). */
export function resolvedOffset(g: GeometryResult, e: MovePointEdit): { dx: number; dy: number } {
  const ratio = (axis: "w" | "h"): number => {
    let best: number | null = null;
    for (const r of e.ref) {
      if (r[axis] < MIN_EXTENT) continue;
      const bz = parsePathBezier(g.paths[r.line]);
      if (!bz) continue;
      const now = lineExtent(bz)[axis];
      const q = now / r[axis];
      if (best == null || q > best) best = q;
    }
    return best ?? 1;
  };
  const sx = e.mode === "relative" || e.mode === "relativeX" ? ratio("w") : 1;
  const sy = e.mode === "relative" || e.mode === "relativeY" ? ratio("h") : 1;
  return { dx: e.dx * sx, dy: e.dy * sy };
}

/** The piece with the point at `p` moved by (dx, dy). */
export function moveGeometryPoint(g: GeometryResult, p: Vec2, dx: number, dy: number): GeometryResult {
  const sh = (q: Vec2): Vec2 => ({ x: q.x + dx, y: q.y + dy });
  const paths: Record<string, string> = {};
  for (const [line, d] of Object.entries(g.paths)) {
    const bz = parsePathBezier(d);
    if (!bz) {
      paths[line] = d;
      continue;
    }
    const atStart = near(bz[0], p), atEnd = near(bz[3], p);
    if (!atStart && !atEnd) {
      paths[line] = d;
      continue;
    }
    const nb: Bezier = [...bz] as Bezier;
    if (atStart) { nb[0] = sh(bz[0]); nb[1] = sh(bz[1]); }
    if (atEnd) { nb[3] = sh(bz[3]); nb[2] = sh(bz[2]); }
    paths[line] = bezierToPath(nb);
  }
  const points: GeometryResult["points"] = {};
  for (const [k, q] of Object.entries(g.points)) points[k] = near(q, p) ? { ...q, x: q.x + dx, y: q.y + dy } : q;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const d of Object.values(paths)) {
    const bz = parsePathBezier(d);
    if (!bz) continue;
    for (const q of bz) {
      minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x);
      minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
    }
  }
  for (const c of Object.values(g.circles ?? {})) {
    minX = Math.min(minX, c.cx - c.r); maxX = Math.max(maxX, c.cx + c.r);
    minY = Math.min(minY, c.cy - c.r); maxY = Math.max(maxY, c.cy + c.r);
  }
  const bbox = Number.isFinite(minX) ? { minX, minY, maxX, maxY } : g.bbox;
  return { ...g, paths, points, bbox };
}

/** Apply a movePoint edit; null (skipped) if its anchor line is missing. */
export function applyMovePoint(g: GeometryResult, e: MovePointEdit): GeometryResult | null {
  const p = pointOf(g, e.at);
  if (!p) return null;
  const { dx, dy } = resolvedOffset(g, e);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return moveGeometryPoint(g, p, dx, dy);
}
