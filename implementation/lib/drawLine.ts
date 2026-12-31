// Draw a new line on a piece (`drawLine` pattern edit).
//
// Both ends are anchored on existing lines of the piece as {line, t} (t along
// the line's DEFINITION direction, like cut anchors), so the new line follows
// the piece when measurements change. With snapping, t is 0 or 1 (a line's
// start / end point); without, any t. The shape is a cubic Bézier whose
// control points are stored chord-relative (`CutBow`, as for curved cuts), so
// they scale with the distance between the ends; no bow = straight line.

import type { GeometryResult } from "./geometry";
import {
  bezierAt,
  bezierToPath,
  buildCutBezier,
  nearestParamOnBezier,
  parsePathBezier,
  resolveAnchorPoint,
  type Bezier,
  type CutBow,
  type SplitAnchor,
  type Vec2,
} from "./split";

export type DrawnLineType = "seam" | "hem" | "aux" | "marker";

export interface DrawLineEdit {
  type: "drawLine";
  part: string;
  /** Name of the new line (`D1`, `D2`, …; the next free one if taken). */
  name: string;
  from: SplitAnchor;
  to: SplitAnchor;
  bow?: CutBow;
  lineType: DrawnLineType;
}

/** First free `D<n>` line name of a piece. */
export function nextDrawnLineName(g: GeometryResult): string {
  for (let n = 1; ; n++) if (!(`D${n}` in g.paths)) return `D${n}`;
}

/** The drawn line's Bézier on the piece, or null if an anchor is missing or
 *  both ends coincide. */
export function drawnLineBezier(g: GeometryResult, from: SplitAnchor, to: SplitAnchor, bow?: CutBow): Bezier | null {
  const a = resolveAnchorPoint(g, from);
  const b = resolveAnchorPoint(g, to);
  if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y) < 1e-6) return null;
  return buildCutBezier(a, b, bow);
}

/** The piece with the drawn line added, or null if it can't be drawn (the
 *  edit is then skipped). */
export function drawLineOnGeometry(g: GeometryResult, e: DrawLineEdit): GeometryResult | null {
  const bz = drawnLineBezier(g, e.from, e.to, e.bow);
  if (!bz) return null;
  const name = e.name && !(e.name in g.paths) ? e.name : nextDrawnLineName(g);
  let bbox = g.bbox;
  for (let i = 0; i <= 16; i++) {
    const p = bezierAt(bz, i / 16);
    bbox = bbox
      ? { minX: Math.min(bbox.minX, p.x), minY: Math.min(bbox.minY, p.y), maxX: Math.max(bbox.maxX, p.x), maxY: Math.max(bbox.maxY, p.y) }
      : { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
  }
  return {
    ...g,
    paths: { ...g.paths, [name]: bezierToPath(bz) },
    lineTypes: { ...g.lineTypes, [name]: e.lineType },
    bbox,
  };
}

// ── Picking anchors (UI) ──────────────────────────────────────────────────────

export interface LineHit {
  pieceId: string;
  line: string;
  t: number;
  point: Vec2;
}

/** Nearest line start/end point within `radius` (snapping on). */
export function snapToLineEnd(
  pieces: { id: string; geometry: GeometryResult }[],
  p: Vec2,
  radius: number,
  includeAux: boolean
): LineHit | null {
  let best: LineHit | null = null;
  let bestD = radius;
  for (const piece of pieces) {
    for (const [line, d] of Object.entries(piece.geometry.paths)) {
      if (!includeAux && piece.geometry.lineTypes[line] === "aux") continue;
      const bz = parsePathBezier(d);
      if (!bz) continue;
      for (const t of [0, 1]) {
        const q = t === 0 ? bz[0] : bz[3];
        const dist = Math.hypot(q.x - p.x, q.y - p.y);
        if (dist < bestD) {
          bestD = dist;
          best = { pieceId: piece.id, line, t, point: { ...q } };
        }
      }
    }
  }
  return best;
}

/** Golden-section search for the nearest parameter in [t − h, t + h]. */
function refineParam(bz: Bezier, p: Vec2, t: number, h: number): number {
  const f = (u: number) => {
    const q = bezierAt(bz, u);
    return (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
  };
  let a = Math.max(0, t - h), b = Math.min(1, t + h);
  const r = (Math.sqrt(5) - 1) / 2;
  for (let i = 0; i < 40; i++) {
    const c = b - r * (b - a), d = a + r * (b - a);
    if (f(c) < f(d)) b = d; else a = c;
  }
  return (a + b) / 2;
}

/** Nearest point on any line within `radius` (snapping off). */
export function snapToLinePoint(
  pieces: { id: string; geometry: GeometryResult }[],
  p: Vec2,
  radius: number,
  includeAux: boolean
): LineHit | null {
  let best: LineHit | null = null;
  let bestD = radius;
  for (const piece of pieces) {
    for (const [line, d] of Object.entries(piece.geometry.paths)) {
      if (!includeAux && piece.geometry.lineTypes[line] === "aux") continue;
      const bz = parsePathBezier(d);
      if (!bz) continue;
      // Cheap reject: a Bézier lies inside its control polygon's bbox.
      const xs = bz.map((q) => q.x), ys = bz.map((q) => q.y);
      if (
        p.x < Math.min(...xs) - bestD || p.x > Math.max(...xs) + bestD ||
        p.y < Math.min(...ys) - bestD || p.y > Math.max(...ys) + bestD
      ) continue;
      const t = refineParam(bz, p, nearestParamOnBezier(bz, p, 120), 1 / 120);
      const q = bezierAt(bz, t);
      const dist = Math.hypot(q.x - p.x, q.y - p.y);
      if (dist < bestD) {
        bestD = dist;
        best = { pieceId: piece.id, line, t, point: q };
      }
    }
  }
  return best;
}
