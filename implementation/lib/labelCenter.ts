// Where a piece's name label goes: the centre of the bounds of its NON-aux
// lines (seam, hem, cut, merge, … and non-aux circles). Aux lines are left out,
// so long construction lines don't pull the label off the piece. Falls back to
// the whole bbox if the piece has no other lines.

import type { GeometryResult } from "./geometry";

type Pt = { x: number; y: number };

/** Points along an SVG path of the form "M x y C x y x y x y [C …]". */
function samplePath(d: string): Pt[] {
  const nums = (d.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
  if (nums.length < 2) return [];
  const out: Pt[] = [{ x: nums[0], y: nums[1] }];
  let p0 = out[0];
  for (let i = 2; i + 5 < nums.length; i += 6) {
    const c1 = { x: nums[i], y: nums[i + 1] };
    const c2 = { x: nums[i + 2], y: nums[i + 3] };
    const p3 = { x: nums[i + 4], y: nums[i + 5] };
    // A cubic lies within its control points, but a curve can stay well
    // inside them, so sample it.
    for (let k = 1; k <= 16; k++) {
      const t = k / 16, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
      out.push({ x: a * p0.x + b * c1.x + c * c2.x + e * p3.x, y: a * p0.y + b * c1.y + c * c2.y + e * p3.y });
    }
    p0 = p3;
  }
  return out;
}

export function labelCenter(g: GeometryResult): Pt | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };
  for (const [name, d] of Object.entries(g.paths)) {
    if (g.lineTypes[name] === "aux") continue;
    for (const p of samplePath(d)) grow(p.x, p.y);
  }
  for (const c of Object.values(g.circles ?? {})) {
    if (c.lineType === "aux") continue;
    grow(c.cx - c.r, c.cy - c.r);
    grow(c.cx + c.r, c.cy + c.r);
  }
  if (Number.isFinite(minX)) return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  const b = g.bbox;
  return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : null;
}
