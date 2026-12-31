// Geometry engine: evaluates point formulas against a measurement set and
// turns the resolved geometry into SVG path data.
//
// Formulas are parsed with expr-eval (a safe math parser) — we never call
// eval() / Function() on user input, per the architecture note.
//
// Formulas may also reference already-resolved sibling points using the syntax
//   point(NAME->x)  or  point(NAME->y)
// These are substituted with the resolved numeric value before expr-eval runs.
// Points are evaluated in dependency order (topological sort); circular
// references are detected and reported as errors.

import { Parser } from "expr-eval";
import type { CircleArcDef, LineDef, LineSpec, Measurements, PartDef } from "./types";
import { excelToExpr } from "./calculatedVariables";

const detectParser = new Parser();

// Part formulas may also use the Excel syntax of calculated_variables.csv
// (e.g. a formula pasted from there: "BrU/10 + if(BrU<120;11;10.5)"). In
// expr-eval ";" is the sequence operator, so such a formula used to evaluate
// silently to NaN. Only formulas with an Excel marker (";", "<>", a leading
// "=") are translated; all others are left untouched.
const EXCEL_MARKER_RE = /;|<>|^\s*=/;

function excelFormula<T>(expr: T): T {
  return typeof expr === "string" && EXCEL_MARKER_RE.test(expr) ? (excelToExpr(expr) as T) : expr;
}

/**
 * Drop malformed line definitions (they used to crash the evaluation) and
 * report them. A line must be an object whose `linePointReferences` is a list
 * of exactly 4 point names (numbers are read as names); its display
 * conditions must be a formula string, boolean or number.
 */
function sanitizeLines(part: PartDef): { part: PartDef; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const lines: PartDef["lines"] = {};
  const raw: unknown = part.lines;
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    if (raw != null) errors["lines"] = `"lines" must be an object of named lines, got ${JSON.stringify(raw)}`;
    return { part: { ...part, lines }, errors };
  }
  for (const [name, l] of Object.entries(raw as Record<string, unknown>)) {
    const shown = JSON.stringify(l);
    const expected = `expected { "linePointReferences": [start, c1, c2, end], "lineType": … } or { "circleDefinition": {…}, "lineType": … }`;
    if (l == null || typeof l !== "object" || Array.isArray(l)) {
      errors[`line ${name}`] = `Malformed line definition ${shown} — ${expected}`;
      continue;
    }
    const def = l as LineDef;
    const badCond = LINE_CONDITION_KEYS.find((k) => def[k] != null && !["string", "boolean", "number"].includes(typeof def[k]));
    if (badCond) {
      errors[`line ${name} → ${badCond}`] = `${badCond} must be a formula string, true/false or a number, got ${JSON.stringify(def[badCond])}`;
      continue;
    }
    // Circle-arc line: "circleDefinition" instead of linePointReferences.
    const circleRaw = findKeyCI(def as unknown as Record<string, unknown>, ["circleDefinition"]);
    if (circleRaw !== undefined) {
      const arc = parseCircleArcDef(circleRaw);
      if (typeof arc === "string") {
        errors[`line ${name} → circleDefinition`] = `${arc} (got ${JSON.stringify(circleRaw)})`;
        continue;
      }
      const { linePointReferences: _ignored, ...rest } = def;
      lines[name] = { ...rest, circleDefinition: arc };
      continue;
    }
    const refs: unknown = def.linePointReferences;
    if (!Array.isArray(refs) || refs.length !== 4 || refs.some((r) => typeof r !== "string" && typeof r !== "number")) {
      errors[`line ${name}`] = `Malformed line definition ${shown} — "linePointReferences" must list exactly 4 point names (a straight line is [A, A, B, B])`;
      continue;
    }
    lines[name] = { ...def, linePointReferences: refs.map(String) as LineDef["linePointReferences"] };
  }
  return { part: { ...part, lines }, errors };
}

/** Value of the first key of `o` matching one of `names`, case-insensitively. */
function findKeyCI(o: Record<string, unknown>, names: string[]): unknown {
  const want = names.map((n) => n.toLowerCase());
  for (const [k, v] of Object.entries(o)) if (want.includes(k.toLowerCase())) return v;
  return undefined;
}

/** Arc directions: +1 = clockwise on screen (y points down), -1 = counter-clockwise. */
const ARC_DIRECTIONS: Record<string, 1 | -1> = {
  right: 1, clockwise: 1, cw: 1,
  left: -1, counterclockwise: -1, anticlockwise: -1, ccw: -1,
};

/** Validate a line's circleDefinition, accepting the spelling variants
 *  (case-insensitive keys, lenghtAlongCircle, cicleDirection). Returns the
 *  canonical form, or an error message. */
function parseCircleArcDef(raw: unknown): CircleArcDef | string {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    return "circleDefinition must be an object { centerPoint, radiusDefPoint, circleDirection, lengthAlongCircle }";
  }
  const o = raw as Record<string, unknown>;
  const asName = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : undefined);
  const centerPoint = asName(findKeyCI(o, ["centerPoint", "centrePoint", "center"]));
  const radiusDefPoint = asName(findKeyCI(o, ["radiusDefPoint", "radiusPoint", "startPoint"]));
  const dir = findKeyCI(o, ["circleDirection", "cicleDirection", "direction"]);
  const len = findKeyCI(o, ["lengthAlongCircle", "lenghtAlongCircle", "length"]);
  if (!centerPoint) return "circleDefinition needs \"centerPoint\" (a point name)";
  if (!radiusDefPoint) return "circleDefinition needs \"radiusDefPoint\" (a point name)";
  if (typeof dir !== "string" || !(dir.trim().toLowerCase() in ARC_DIRECTIONS)) {
    return `circleDirection must be one of ${Object.keys(ARC_DIRECTIONS).join(", ")}`;
  }
  if (typeof len !== "string" && typeof len !== "number") {
    return "circleDefinition needs \"lengthAlongCircle\" (cm along the circle, number or formula)";
  }
  return { centerPoint, radiusDefPoint, circleDirection: dir.trim().toLowerCase(), lengthAlongCircle: String(len) };
}

/** Cubic Bézier segments (each ≤ 30°, radial error < 4e-7·r) approximating the arc around `c` from
 *  `start` over arc length `len` in direction `dir` (+1 = clockwise on screen). */
function arcBeziers(c: Vec2, start: Vec2, len: number, dir: 1 | -1): Bezier[] {
  const r = Math.hypot(start.x - c.x, start.y - c.y);
  const total = len / r; // radians
  const n = Math.max(1, Math.ceil(total / (Math.PI / 6) - 1e-9));
  const phi = total / n;
  const k = (4 / 3) * Math.tan(phi / 4) * r;
  const at = (th: number): Vec2 => ({ x: c.x + r * Math.cos(th), y: c.y + r * Math.sin(th) });
  const tan = (th: number): Vec2 => ({ x: -Math.sin(th) * dir, y: Math.cos(th) * dir });
  const th0 = Math.atan2(start.y - c.y, start.x - c.x);
  const out: Bezier[] = [];
  for (let i = 0; i < n; i++) {
    const a = th0 + dir * phi * i;
    const b = th0 + dir * phi * (i + 1);
    const p0 = i === 0 ? { x: start.x, y: start.y } : at(a);
    const p3 = at(b);
    const t0 = tan(a);
    const t1 = tan(b);
    out.push([
      p0,
      { x: p0.x + k * t0.x, y: p0.y + k * t0.y },
      { x: p3.x - k * t1.x, y: p3.y - k * t1.y },
      p3,
    ] as unknown as Bezier);
  }
  return out;
}

/** A circle arc resolved to geometry: the drawn segments plus the whole circle
 *  (for prolonging the arc along its circle). */
interface ResolvedArc { segs: Bezier[]; circle: Bezier[]; note?: string }

function resolveArc(
  a: CircleArcDef,
  points: Record<string, ResolvedPoint>,
  evalLength: (expr: string) => number
): ResolvedArc | { error: string; key?: string } {
  const missing = [a.centerPoint, a.radiusDefPoint].filter((r) => !(r in points));
  if (missing.length) return { error: `Unknown / unresolved point(s): ${[...new Set(missing)].join(", ")}` };
  const c = points[a.centerPoint];
  const st = points[a.radiusDefPoint];
  let len: number;
  try {
    len = evalLength(a.lengthAlongCircle);
  } catch (err) {
    return { error: `Cannot evaluate "${a.lengthAlongCircle}": ${(err as Error).message}`, key: "lengthAlongCircle" };
  }
  const r = Math.hypot(st.x - c.x, st.y - c.y);
  if (r < 1e-9) return { error: `radiusDefPoint "${a.radiusDefPoint}" lies on centerPoint "${a.centerPoint}" (radius 0)` };
  let dir = ARC_DIRECTIONS[a.circleDirection];
  if (len < 0) { len = -len; dir = dir === 1 ? -1 : 1; } // negative = other way round
  if (len === 0) return { error: "lengthAlongCircle is 0; nothing to draw" };
  const full = 2 * Math.PI * r;
  let note: string | undefined;
  if (len > full + 1e-9) {
    note = `lengthAlongCircle ${len.toFixed(2)} exceeds the full circle (${full.toFixed(2)}); drawing the full circle`;
    len = full;
  }
  return { segs: arcBeziers(c, st, len, dir), circle: arcBeziers(c, st, full, dir), note };
}

/** A copy of the part with every Excel-style formula translated to expr-eval. */
function normalizeFormulas(part: PartDef): PartDef {
  const mapValues = <V>(o: Record<string, V>, f: (v: V) => V): Record<string, V> =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]));
  return {
    ...part,
    local_variables: part.local_variables && mapValues(part.local_variables, excelFormula),
    points: mapValues(part.points, (pd) => ({ ...pd, x: excelFormula(pd.x), y: excelFormula(pd.y) })),
    lines: mapValues(part.lines, (l) => ({
      ...l,
      condition: excelFormula(l.condition),
      conditionForLineToBeDisplayed: excelFormula(l.conditionForLineToBeDisplayed),
      ...(l.circleDefinition
        ? { circleDefinition: { ...l.circleDefinition, lengthAlongCircle: excelFormula(l.circleDefinition.lengthAlongCircle) } }
        : {}),
    })),
    circles:
      part.circles &&
      mapValues(part.circles, (c) => ({ ...c, radius: excelFormula(c.radius), condition: excelFormula(c.condition) })),
  };
}

const OP_BUCKETS = ["unaryOps", "binaryOps", "ternaryOps", "functions", "consts"] as const;

function makeParser(variableNames: Iterable<string>): Parser {
  const parser = new Parser();
  for (const bucket of OP_BUCKETS) {
    const table = (parser as unknown as Record<string, Record<string, unknown>>)[bucket];
    for (const name of variableNames) delete table[name];
  }
  return parser;
}

export interface ResolvedPoint {
  x: number;
  y: number;
  pointType?: string;
  position?: string;
}

/** An evaluated circle (pattern units). */
export interface ResolvedCircle {
  cx: number;
  cy: number;
  r: number;
  lineType?: string;
}

/** Grow a bbox to include circles (returns a new bbox; null stays null if no
 *  circles). */
export function boundsWithCircles(
  bbox: GeometryResult["bbox"],
  circles: Record<string, ResolvedCircle> | undefined
): GeometryResult["bbox"] {
  let b = bbox ? { ...bbox } : null;
  for (const c of Object.values(circles ?? {})) {
    b = b
      ? { minX: Math.min(b.minX, c.cx - c.r), minY: Math.min(b.minY, c.cy - c.r), maxX: Math.max(b.maxX, c.cx + c.r), maxY: Math.max(b.maxY, c.cy + c.r) }
      : { minX: c.cx - c.r, minY: c.cy - c.r, maxX: c.cx + c.r, maxY: c.cy + c.r };
  }
  return b;
}

export interface GeometryResult {
  points: Record<string, ResolvedPoint>;
  /** SVG path "d" strings, keyed by line name. */
  paths: Record<string, string>;
  /** lineType for each line, keyed by line name — used for rendering decisions. */
  lineTypes: Record<string, string | undefined>;
  /** Evaluated local_variables (name → numeric value). Exposed for debugging. */
  localValues: Record<string, number>;
  bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
  errors: Record<string, string>;
  /** Per-line specifications (allowance type, merge marker), keyed by line
   *  name. Set by `lineSpec` pattern edits; a missing entry means the default
   *  (`DEFAULT_LINE_SPEC`). Carried over to fragments when a piece is cut. */
  lineSpecs?: Record<string, LineSpec>;
  /** Evaluated circles by name (markings; not part of the outline). */
  circles?: Record<string, ResolvedCircle>;
  /** Lines turned into markers by a lineSpec edit: their previous lineType,
   *  restored when a later lineSpec makes them something else again. */
  lineTypesBeforeMarker?: Record<string, string | undefined>;
}

// ── Geometric function helpers ────────────────────────────────────────────────
// Points can declare "x&y": "f:funcName(arg1,arg2,...)" to compute both
// coordinates at once using a named geometric operation.

// The argument list may itself contain parentheses — arithmetic groupings or
// `point(NAME->x)` cross-references — so capture everything up to the final ")".
const GEO_FUNC_RE = /^f:(\w+)\((.*)\)$/;

function parseGeoFunc(expr: string): { func: string; args: string[] } | null {
  const m = GEO_FUNC_RE.exec(expr.trim());
  if (!m) return null;
  // Split at top-level commas only, so an argument may itself be a formula
  // with a function call, e.g. if(hAbn < 4.5, SP, EP).
  const args: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of m[2]) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) { args.push(cur); cur = ""; }
    else cur += ch;
  }
  args.push(cur);
  return { func: m[1], args: args.map((s) => s.trim()).filter(Boolean) };
}

/** f:prolongLineToReachLength (+ its older name): d = the total length.
 *  f:prolongLineToAddLength (+ the spelling "…Lenght"): d = the added length. */
const PROLONG_FUNCS = new Set([
  "prolongLineToReachLength",
  "prolongStraightLineToReachLength",
  "prolongLineToAddLength",
  "prolongLineToAddLenght",
]);
const PROLONG_ADD_FUNCS = new Set(["prolongLineToAddLength", "prolongLineToAddLenght"]);

/** A line referenced by a geo-function argument: the exact name, or — for a
 *  bare number like "5" — the line "L5". */
function resolveLineName(arg: string, part: PartDef): string | null {
  if (part.lines[arg]) return arg;
  if (/^\d+$/.test(arg) && part.lines[`L${arg}`]) return `L${arg}`;
  return null;
}

/** Returns the unique point names referenced by a named line. */
function linePointDeps(lineName: string, part: PartDef): string[] {
  const line = part.lines[lineName];
  if (!line) return [];
  if (line.circleDefinition) {
    const a = line.circleDefinition;
    return [...new Set([a.centerPoint, a.radiusDefPoint, ...pointDepsOf(a.lengthAlongCircle)])];
  }
  return [...new Set(line.linePointReferences ?? [])];
}

// ── Cubic Bézier intersection ──────────────────────────────────────────────
// A "line" in this model is a cubic Bézier defined by four control points
// [P0, C1, C2, P3]. A straight segment is the degenerate case where the
// controls lie on the chord (e.g. [A, A, B, B]). Intersecting two curves
// therefore requires a curve-aware method, NOT intersecting the P0→P3 chords.
//
// We use recursive de-Casteljau subdivision with axis-aligned bounding-box
// rejection: if two sub-curves' boxes don't overlap they can't cross; once a
// pair's boxes are smaller than the tolerance we've localised a crossing.
// This converges geometrically and naturally handles straight ↔ curved,
// curved ↔ curved, and degenerate cases alike.

type Vec2 = { x: number; y: number };
type Bezier = [Vec2, Vec2, Vec2, Vec2];

const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Split a cubic Bézier at t = 0.5 into its left and right halves. */
function splitBezier(b: Bezier): [Bezier, Bezier] {
  const p01 = mid(b[0], b[1]);
  const p12 = mid(b[1], b[2]);
  const p23 = mid(b[2], b[3]);
  const p012 = mid(p01, p12);
  const p123 = mid(p12, p23);
  const p0123 = mid(p012, p123);
  return [
    [b[0], p01, p012, p0123],
    [p0123, p123, p23, b[3]],
  ];
}

interface Box { minX: number; minY: number; maxX: number; maxY: number }

function bezierBox(b: Bezier): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of b) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

const boxesOverlap = (a: Box, b: Box): boolean =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

const boxSize = (b: Box): number => Math.max(b.maxX - b.minX, b.maxY - b.minY);

/** A cubic whose control points lie on its chord (within `tol`) is a straight
 *  segment. A zero-length "curve" counts as straight too. */
function isStraight(b: Bezier, tol: number): boolean {
  const dx = b[3].x - b[0].x, dy = b[3].y - b[0].y;
  const L = Math.hypot(dx, dy);
  const off = (p: Vec2) => (L === 0 ? Math.hypot(p.x - b[0].x, p.y - b[0].y) : Math.abs((p.x - b[0].x) * dy - (p.y - b[0].y) * dx) / L);
  if (off(b[1]) > tol || off(b[2]) > tol) return false;
  if (L === 0) return true;
  // Controls must also lie within the segment (no overshoot beyond the ends).
  const along = (p: Vec2) => ((p.x - b[0].x) * dx + (p.y - b[0].y) * dy) / (L * L);
  return [b[1], b[2]].every((p) => along(p) >= -1e-9 && along(p) <= 1 + 1e-9);
}

/**
 * Exact intersection of segments p1p2 and q1q2. Crossing/touching → that
 * point. Collinear and overlapping → both ends of the overlap plus its
 * midpoint (so callers that ignore hits at their own endpoints still notice
 * an overlap). Disjoint/parallel → none.
 */
function intersectSegments(p1: Vec2, p2: Vec2, q1: Vec2, q2: Vec2, tol: number): Vec2[] {
  const r = { x: p2.x - p1.x, y: p2.y - p1.y };
  const s = { x: q2.x - q1.x, y: q2.y - q1.y };
  const qp = { x: q1.x - p1.x, y: q1.y - p1.y };
  const rr = r.x * r.x + r.y * r.y;
  const ss = s.x * s.x + s.y * s.y;
  const cross = r.x * s.y - r.y * s.x;
  const lr = Math.sqrt(rr), ls = Math.sqrt(ss);

  // Degenerate (point) segments.
  const distToSeg = (p: Vec2, a: Vec2, v: { x: number; y: number }, vv: number) => {
    const t = vv > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * v.x + (p.y - a.y) * v.y) / vv)) : 0;
    return Math.hypot(p.x - (a.x + t * v.x), p.y - (a.y + t * v.y));
  };
  if (lr <= tol && ls <= tol) return Math.hypot(qp.x, qp.y) <= tol ? [{ ...p1 }] : [];
  if (lr <= tol) return distToSeg(p1, q1, s, ss) <= tol ? [{ ...p1 }] : [];
  if (ls <= tol) return distToSeg(q1, p1, r, rr) <= tol ? [{ ...q1 }] : [];

  if (Math.abs(cross) > tol * Math.max(lr, ls)) {
    // Not parallel: unique crossing, if within both segments (with tolerance).
    const t = (qp.x * s.y - qp.y * s.x) / cross;
    const u = (qp.x * r.y - qp.y * r.x) / cross;
    const et = tol / lr, eu = tol / ls;
    if (t < -et || t > 1 + et || u < -eu || u > 1 + eu) return [];
    return [{ x: p1.x + t * r.x, y: p1.y + t * r.y }];
  }
  // Parallel: collinear only if q1 lies on p's line.
  if (Math.abs(qp.x * r.y - qp.y * r.x) / lr > tol) return [];
  const t0 = (qp.x * r.x + qp.y * r.y) / rr;
  const t1 = ((q2.x - p1.x) * r.x + (q2.y - p1.y) * r.y) / rr;
  const lo = Math.max(0, Math.min(t0, t1));
  const hi = Math.min(1, Math.max(t0, t1));
  const at = (t: number) => ({ x: p1.x + t * r.x, y: p1.y + t * r.y });
  if (hi < lo - tol / lr) return []; // collinear but apart
  if ((hi - lo) * lr <= tol) return [at((lo + hi) / 2)]; // touching end to end
  return [at(lo), at((lo + hi) / 2), at(hi)];
}

/**
 * Find every point where two cubic Béziers cross, via recursive subdivision.
 * `tol` is the positional tolerance in geometry units. Returned points are
 * de-duplicated so a single crossing yields a single point.
 */
export function intersectBeziers(a: Bezier, b: Bezier, tol = 1e-6): Vec2[] {
  // Two straight segments (the common case: [A,A,B,B] lines): exact
  // intersection, no subdivision. Subdividing two COINCIDENT segments produced
  // ~length/tol "crossings" (a million for tol = 1e-6·size), and the quadratic
  // de-duplication below then froze the browser — e.g. merge-candidate bridges
  // running along an edge of a part that had been aligned flush.
  if (isStraight(a, tol) && isStraight(b, tol)) return intersectSegments(a[0], a[3], b[0], b[3], tol);

  const hits: Vec2[] = [];
  // Safety budget for curves that (partly) coincide: stop subdividing once
  // this many hits exist — a real crossing set is far smaller.
  const MAX_HITS = 256;

  const recurse = (c1: Bezier, c2: Bezier, depth: number): void => {
    if (hits.length >= MAX_HITS) return;
    const box1 = bezierBox(c1);
    const box2 = bezierBox(c2);
    if (!boxesOverlap(box1, box2)) return;

    const s1 = boxSize(box1);
    const s2 = boxSize(box2);

    // Converged: both boxes are tiny (or we've recursed deep enough). The
    // crossing is the centre of the overlapping region.
    if ((s1 < tol && s2 < tol) || depth >= 60) {
      hits.push({
        x: (Math.max(box1.minX, box2.minX) + Math.min(box1.maxX, box2.maxX)) / 2,
        y: (Math.max(box1.minY, box2.minY) + Math.min(box1.maxY, box2.maxY)) / 2,
      });
      return;
    }

    // Subdivide the larger curve to keep the box sizes balanced.
    if (s1 >= s2) {
      const [l, r] = splitBezier(c1);
      recurse(l, c2, depth + 1);
      recurse(r, c2, depth + 1);
    } else {
      const [l, r] = splitBezier(c2);
      recurse(c1, l, depth + 1);
      recurse(c1, r, depth + 1);
    }
  };

  recurse(a, b, 0);

  // De-duplicate crossings that converged to the same location.
  const eps = tol * 100;
  const unique: Vec2[] = [];
  for (const h of hits) {
    if (!unique.some((u) => Math.hypot(u.x - h.x, u.y - h.y) <= eps)) unique.push(h);
  }
  return unique;
}

/**
 * Intersect two infinite lines, each given by two distinct points on it.
 * Returns null when the lines are parallel (or coincident).
 */
function infiniteLineIntersection(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): Vec2 | null {
  const rx = a1.x - a0.x;
  const ry = a1.y - a0.y;
  const sx = b1.x - b0.x;
  const sy = b1.y - b0.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-12) return null;
  const t = ((b0.x - a0.x) * sy - (b0.y - a0.y) * sx) / denom;
  return { x: a0.x + t * rx, y: a0.y + t * ry };
}

// ── Intersection of PROLONGED lines (intersectLines fallback) ────────────────
// When two lines don't cross, each is extended straight along the tangent at
// ONE of its ends: the end closer to the other line. The tangent runs control
// point → end (C2→P3 / C1→P0); if that control point coincides with the end
// (straight [A,A,B,B]), the next one is used, then the other end — the same
// rule as prolongLineToReachLength.

interface EndRay { tip: Vec2; dir: Vec2 }

function endTangentRay(b: Bezier, atEnd: boolean): EndRay | null {
  const tip = atEnd ? b[3] : b[0];
  const others = atEnd ? [b[2], b[1], b[0]] : [b[1], b[2], b[3]];
  const scale = Math.max(1, ...b.map((p) => Math.hypot(p.x - b[0].x, p.y - b[0].y)));
  const from = others.find((p) => Math.hypot(tip.x - p.x, tip.y - p.y) > 1e-9 * scale);
  if (!from) return null;
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  return { tip, dir: { x: dx / len, y: dy / len } };
}

/** Approximate distance from p to a Bézier (polyline of 64 chords). */
function distToBezier(p: Vec2, b: Bezier): number {
  let best = Infinity;
  let prev = b[0];
  for (let i = 1; i <= 64; i++) {
    const cur = bezierAt(b, i / 64);
    const vx = cur.x - prev.x;
    const vy = cur.y - prev.y;
    const l2 = vx * vx + vy * vy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - prev.x) * vx + (p.y - prev.y) * vy) / l2));
    best = Math.min(best, Math.hypot(p.x - (prev.x + t * vx), p.y - (prev.y + t * vy)));
    prev = cur;
  }
  return best;
}

/** The tangent ray at the end of `b` that is closer to `other`. */
function closerEndRay(b: Bezier, other: Bezier): EndRay | null {
  const atEnd = distToBezier(b[3], other) <= distToBezier(b[0], other);
  return endTangentRay(b, atEnd);
}

/**
 * Intersection of two non-crossing lines, each prolonged along its closer-end
 * tangent. Candidates: ray 1 hitting curve 2, curve 1 hitting ray 2, and ray 1
 * meeting ray 2 (both forward). The one needing the least total extension
 * wins. If no forward hit exists, the two tangent lines are intersected as
 * infinite lines (for two straight lines this is the old behaviour, and the
 * result is the same point in every case). Null = tangents parallel.
 */
function intersectProlonged(b1: Bezier, b2: Bezier): Vec2 | null {
  const r1 = closerEndRay(b1, b2);
  const r2 = closerEndRay(b2, b1);
  if (!r1 || !r2) return null;

  // A ray as a long straight Bézier, far beyond both lines.
  const all = [...b1, ...b2];
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const far = 100 * (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 1);
  const rayBez = (r: EndRay): Bezier => {
    const end = { x: r.tip.x + r.dir.x * far, y: r.tip.y + r.dir.y * far };
    return [r.tip, r.tip, end, end] as unknown as Bezier;
  };

  let best: { p: Vec2; cost: number } | null = null;
  const consider = (p: Vec2, cost: number) => {
    if (!best || cost < best.cost) best = { p, cost };
  };
  for (const [ray, curve] of [[r1, b2], [r2, b1]] as const) {
    for (const hit of intersectBeziers(rayBez(ray), curve)) {
      consider(hit, Math.hypot(hit.x - ray.tip.x, hit.y - ray.tip.y));
    }
  }
  // Ray × ray (forward on both).
  const denom = r1.dir.x * r2.dir.y - r1.dir.y * r2.dir.x;
  if (Math.abs(denom) > 1e-12) {
    const wx = r2.tip.x - r1.tip.x;
    const wy = r2.tip.y - r1.tip.y;
    const s = (wx * r2.dir.y - wy * r2.dir.x) / denom;
    const u = (wx * r1.dir.y - wy * r1.dir.x) / denom;
    if (s >= -1e-9 && u >= -1e-9) {
      consider({ x: r1.tip.x + s * r1.dir.x, y: r1.tip.y + s * r1.dir.y }, s + u);
    }
  }
  if (best) return (best as { p: Vec2 }).p;

  return infiniteLineIntersection(
    r1.tip, { x: r1.tip.x + r1.dir.x, y: r1.tip.y + r1.dir.y },
    r2.tip, { x: r2.tip.x + r2.dir.x, y: r2.tip.y + r2.dir.y }
  );
}

// ── Lines as segment lists (Bézier line = 1 segment, circle arc = several) ──

interface LineShape {
  segs: Bezier[];
  /** Circle arcs only: the whole circle, the arc's prolongation. */
  circle?: Bezier[];
}

function distToBeziers(p: Vec2, bs: Bezier[]): number {
  return Math.min(...bs.map((b) => distToBezier(p, b)));
}

/** All crossings of two segment lists, in order along the first line, with
 *  duplicates at shared segment joints removed. */
function crossSegs(a: Bezier[], b: Bezier[]): Vec2[] {
  const out: Vec2[] = [];
  for (const sa of a) {
    for (const sb of b) {
      for (const p of intersectBeziers(sa, sb)) {
        if (!out.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6)) out.push(p);
      }
    }
  }
  return out;
}

function crossLineShapes(a: LineShape, b: LineShape): Vec2[] {
  return crossSegs(a.segs, b.segs);
}

/**
 * Intersection when the drawn lines don't cross.
 * - Two Bézier lines: `intersectProlonged` (closer-end tangents).
 * - With a circle arc: the arc is prolonged along its whole circle; a Bézier
 *   line is prolonged along the tangent at its end closer to the arc. Of all
 *   crossings of these prolongations, the one closest to the two drawn lines
 *   wins (sum of distances).
 */
function intersectProlongedShapes(a: LineShape, b: LineShape): Vec2 | null {
  if (!a.circle && !b.circle) return intersectProlonged(a.segs[0], b.segs[0]);
  const all = [...a.segs, ...b.segs, ...(a.circle ?? []), ...(b.circle ?? [])].flat();
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const far = 100 * (Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 1);
  const extended = (sh: LineShape, other: LineShape): Bezier[] => {
    if (sh.circle) return sh.circle;
    const bz = sh.segs[0];
    const target = other.circle ?? other.segs;
    const atEnd = distToBeziers(bz[3], target) <= distToBeziers(bz[0], target);
    const ray = endTangentRay(bz, atEnd);
    if (!ray) return [bz];
    const end = { x: ray.tip.x + ray.dir.x * far, y: ray.tip.y + ray.dir.y * far };
    return [bz, [ray.tip, ray.tip, end, end] as unknown as Bezier];
  };
  const hits = crossSegs(extended(a, b), extended(b, a));
  let best: Vec2 | null = null;
  let bestCost = Infinity;
  for (const h of hits) {
    const cost = distToBeziers(h, a.segs) + distToBeziers(h, b.segs);
    if (cost < bestCost) { bestCost = cost; best = h; }
  }
  return best;
}

// ── Arc-length traversal of a cubic Bézier ───────────────────────────────────
// Used to locate a point a given distance along a "line" (which may be curved)
// and to read the curve's tangent there, so we can drop a perpendicular.

/** Evaluate a cubic Bézier B(t), t ∈ [0,1]. */
function bezierAt(b: Bezier, t: number): Vec2 {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const c1 = 3 * mt * mt * t;
  const c2 = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * b[0].x + c1 * b[1].x + c2 * b[2].x + d * b[3].x,
    y: a * b[0].y + c1 * b[1].y + c2 * b[2].y + d * b[3].y,
  };
}

/**
 * Find the point a given arc length from a Bézier's start point, plus the unit
 * tangent of the curve there. The curve is approximated as a fine polyline so
 * this works uniformly for straight segments ([A,A,B,B]) and curved ones.
 *
 * `total` (the curve's full length) is always returned. `point`/`tangent` are
 * present only when `dist` lies within [0, total] (a small tolerance is
 * allowed for floating-point overshoot at the endpoints).
 */
function pointAlongBezier(
  b: Bezier,
  dist: number,
  samples = 2000
): { total: number; point?: Vec2; tangent?: Vec2 } {
  const pts: Vec2[] = [bezierAt(b, 0)];
  const cum: number[] = [0];
  for (let i = 1; i <= samples; i++) {
    const cur = bezierAt(b, i / samples);
    const prev = pts[i - 1];
    cum.push(cum[i - 1] + Math.hypot(cur.x - prev.x, cur.y - prev.y));
    pts.push(cur);
  }
  const total = cum[cum.length - 1];
  if (total === 0) return { total };

  const tolerance = 1e-7 * total;
  if (dist < -tolerance || dist > total + tolerance) return { total };

  const target = Math.max(0, Math.min(dist, total));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < target) i++;
  const segStart = cum[i - 1];
  const segLen = cum[i] - segStart;
  const f = segLen > 0 ? (target - segStart) / segLen : 0;
  const a = pts[i - 1];
  const c = pts[i];
  const point = { x: a.x + (c.x - a.x) * f, y: a.y + (c.y - a.y) * f };
  const tangent = { x: c.x - a.x, y: c.y - a.y };
  return { total, point, tangent };
}

// ── Point cross-reference helpers ─────────────────────────────────────────────

const POINT_REF_RE = /point\(([^)]+)->([xy])\)/g;

function pointDepsOf(formula: string): string[] {
  const names: string[] = [];
  const re = new RegExp(POINT_REF_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(formula)) !== null) names.push(m[1]);
  return names;
}

/** Keys of a line that gate its display; all present ones must be true. */
const LINE_CONDITION_KEYS = ["condition", "conditionForLineToBeDisplayed"] as const;

/** A line's display conditions as formulas (absent / empty ones skipped).
 *  A JSON boolean or number is accepted too (true/false, non-zero = true). */
function lineConditions(line: LineDef): { key: string; expr: string }[] {
  const out: { key: string; expr: string }[] = [];
  for (const key of LINE_CONDITION_KEYS) {
    const v: unknown = line[key];
    if (typeof v === "boolean") out.push({ key, expr: v ? "1" : "0" });
    else if (typeof v === "number") out.push({ key, expr: String(v) });
    else if (typeof v === "string" && v.trim() !== "") out.push({ key, expr: v });
  }
  return out;
}

function inlinePointRefs(
  formula: string,
  resolved: Record<string, ResolvedPoint>
): string {
  return formula.replace(POINT_REF_RE, (match, name: string, coord: string) => {
    const pt = resolved[name];
    if (!pt) throw new Error(`Point "${name}" is not yet resolved (used in ${match})`);
    return String(pt[coord as "x" | "y"]);
  });
}

// ── Topological sort ──────────────────────────────────────────────────────────

function topoSort(
  names: string[],
  depsOf: (name: string) => string[]
): string[] {
  const result: string[] = [];
  const visited = new Set<string>();
  const inStack = new Set<string>();

  function visit(name: string): void {
    if (visited.has(name)) return;
    if (inStack.has(name)) throw new Error(`Circular point reference at "${name}"`);
    inStack.add(name);
    for (const dep of depsOf(name)) {
      if (names.includes(dep)) visit(dep);
    }
    inStack.delete(name);
    visited.add(name);
    result.push(name);
  }

  for (const name of names) visit(name);
  return result;
}

// ── Public API ────────────────────────────────────────────────────────────────

export function collectVariables(part: PartDef): string[] {
  part = normalizeFormulas(sanitizeLines(part).part);
  const vars = new Set<string>();
  // Local variable names are NOT measurement inputs — exclude them from results
  // but DO scan their formulas so that any measurements they reference are included.
  const localNames = new Set(Object.keys(part.local_variables ?? {}));

  for (const expr of Object.values(part.local_variables ?? {})) {
    try {
      for (const v of detectParser.parse(expr).variables()) {
        if (!localNames.has(v)) vars.add(v);
      }
    } catch {}
  }

  for (const pd of Object.values(part.points)) {
    // Geometric-function points have no direct formula references; their
    // measurement variables come in through their line endpoint points.
    if (pd["x&y"]) continue;
    for (const expr of [pd.x, pd.y]) {
      if (typeof expr !== "string") continue;
      const stripped = expr.replace(POINT_REF_RE, "0");
      try {
        for (const v of detectParser.parse(stripped).variables()) {
          if (!localNames.has(v)) vars.add(v);
        }
      } catch {
        // Ignore parse errors; they surface during evaluation.
      }
    }
  }

  // Circle radii and conditions can reference variables too.
  for (const c of Object.values(part.circles ?? {})) {
    for (const expr of [c.radius, c.condition?.replace(CONDITION_IF_RE, "")]) {
      if (typeof expr !== "string" || expr.trim() === "") continue;
      try {
        for (const v of detectParser.parse(expr.replace(POINT_REF_RE, "0")).variables()) {
          if (!localNames.has(v)) vars.add(v);
        }
      } catch {
        // surfaces during evaluation
      }
    }
  }

  // Line visibility conditions can reference variables too.
  for (const line of Object.values(part.lines)) {
    const arcExprs = line.circleDefinition ? [{ expr: line.circleDefinition.lengthAlongCircle }] : [];
    for (const { expr } of [...lineConditions(line), ...arcExprs]) {
      const stripped = expr.replace(CONDITION_IF_RE, "").replace(POINT_REF_RE, "0");
      try {
        for (const v of detectParser.parse(stripped).variables()) {
          if (!localNames.has(v)) vars.add(v);
        }
      } catch {
        // Ignore parse errors; they surface during evaluation.
      }
    }
  }
  return [...vars].sort();
}

function evalFormula(parser: Parser, expr: string, scope: Measurements): number {
  const value = parser.parse(expr).evaluate(scope);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Expression did not produce a finite number (got ${value})`);
  }
  return value;
}

// A line's optional `condition` may be written with a leading "if" keyword,
// e.g. "if hAbn > 4.5". Strip it before handing the expression to expr-eval.
const CONDITION_IF_RE = /^\s*if\b\s*/i;

/**
 * Evaluate a line's visibility condition to a boolean. Comparison expressions
 * yield a boolean directly; a numeric result is treated as truthy when non-zero
 * (0 → hidden). Sibling-point references are resolved first, like other formulas.
 */
function evalCondition(
  parser: Parser,
  raw: string,
  resolved: Record<string, ResolvedPoint>,
  scope: Measurements
): boolean {
  const expr = inlinePointRefs(raw.replace(CONDITION_IF_RE, ""), resolved).trim();
  if (expr === "") throw new Error("Empty condition");
  const value = parser.parse(expr).evaluate(scope);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Condition did not produce a finite value (got ${value})`);
    }
    return value !== 0;
  }
  throw new Error(`Condition must evaluate to a boolean or number (got ${typeof value})`);
}

/** `matchPoints`: match points defined by other loaded parts (name → point),
 *  used by "x&y": "f:isMatchPoint(name)" (lib/matchVariables.ts). */
export function evaluatePart(
  part: PartDef,
  measurements: Measurements,
  matchPoints: Record<string, { x: number; y: number }> = {}
): GeometryResult {
  const sane = sanitizeLines(part);
  part = normalizeFormulas(sane.part);
  const points: Record<string, ResolvedPoint> = {};
  const paths: Record<string, string> = {};
  const lineTypes: Record<string, string | undefined> = {};
  const errors: Record<string, string> = { ...sane.errors };

  // Build a parser that won't shadow any user-defined name (measurements + locals)
  const localVarNames = Object.keys(part.local_variables ?? {});
  const parser = makeParser([...Object.keys(measurements), ...localVarNames]);

  // ── Evaluate local variables ───────────────────────────────────────────────
  // They can reference measurements and each other, so topo-sort them first.
  const localScope: Measurements = {};

  if (part.local_variables && localVarNames.length > 0) {
    // Detect inter-local dependencies with a parser that has the local names
    // stripped from its built-ins, so a local named like a built-in (e.g.
    // "length") is still seen as a referenced variable for topo-sorting.
    const localDetectParser = makeParser(localVarNames);
    const localDepsOf = (name: string): string[] => {
      const expr = part.local_variables![name];
      try {
        return localDetectParser.parse(expr).variables().filter((v) => localVarNames.includes(v));
      } catch {
        return [];
      }
    };

    let sortedLocalNames: string[];
    try {
      sortedLocalNames = topoSort(localVarNames, localDepsOf);
    } catch (err) {
      errors["local variables (cycle)"] = (err as Error).message;
      sortedLocalNames = localVarNames;
    }

    // Evaluate each local variable; accumulate into localScope so later locals
    // can reference earlier ones.
    const runningScope = { ...measurements };
    for (const name of sortedLocalNames) {
      try {
        const val = evalFormula(parser, part.local_variables![name], runningScope);
        localScope[name] = val;
        runningScope[name] = val;
      } catch (err) {
        errors[`local variable ${name}`] = `Cannot evaluate "${part.local_variables![name]}": ${(err as Error).message}`;
      }
    }
  }

  // Full scope available to point formulas: measurements + resolved locals
  const fullScope: Measurements = { ...measurements, ...localScope };
  // Arc lengths may use variables and point(NAME->x|y) refs resolved so far.
  const evalLength = (expr: string) => evalFormula(parser, inlinePointRefs(expr, points), fullScope);

  const pointNames = Object.keys(part.points);

  const depsOf = (name: string): string[] => {
    const pd = part.points[name];
    const xyExpr = pd["x&y"];
    if (xyExpr) {
      // Geo-function: depends on the endpoint points of the referenced lines.
      const gf = parseGeoFunc(xyExpr);
      if (gf?.func === "intersectLines") {
        return [...new Set(gf.args.flatMap((l) => linePointDeps(l, part)))];
      }
      if (gf?.func === "lotPointOnLineAtDistance") {
        // Depends on the endpoints of the referenced line plus any sibling
        // points referenced from its distance formulas.
        const lineDeps = gf.args[0] ? linePointDeps(gf.args[0], part) : [];
        const exprDeps = [...pointDepsOf(gf.args[1] ?? ""), ...pointDepsOf(gf.args[2] ?? "")];
        return [...new Set([...lineDeps, ...exprDeps])];
      }
      if (gf && PROLONG_FUNCS.has(gf.func)) {
        const lineName = gf.args[0] ? resolveLineName(gf.args[0], part) : null;
        const lineDeps = lineName ? linePointDeps(lineName, part) : [];
        const exprDeps = [...pointDepsOf(gf.args[1] ?? ""), ...pointDepsOf(gf.args[2] ?? "")];
        return [...new Set([...lineDeps, ...exprDeps])];
      }
      return [];
    }
    return [...pointDepsOf(pd.x ?? ""), ...pointDepsOf(pd.y ?? "")];
  };

  let sortedNames: string[];
  try {
    sortedNames = topoSort(pointNames, depsOf);
  } catch (err) {
    errors["points (cycle)"] = (err as Error).message;
    sortedNames = pointNames;
  }

  for (const name of sortedNames) {
    const pd = part.points[name];
    const xyExpr = pd["x&y"];

    if (xyExpr) {
      // ── Geometric function ────────────────────────────────────────────────
      const gf = parseGeoFunc(xyExpr);
      if (!gf) {
        errors[`point ${name}`] = `Cannot parse geometric expression: ${xyExpr}`;
        continue;
      }
      if (gf.func === "intersectLines") {
        if (gf.args.length !== 2) {
          errors[`point ${name}`] = `intersectLines requires 2 line arguments, got ${gf.args.length}`;
          continue;
        }
        const [l1name, l2name] = gf.args;
        const l1 = part.lines[l1name];
        const l2 = part.lines[l2name];
        if (!l1) { errors[`point ${name}`] = `Unknown line "${l1name}"`; continue; }
        if (!l2) { errors[`point ${name}`] = `Unknown line "${l2name}"`; continue; }
        // Each line as its cubic segment(s): one for a Bézier line (all four
        // control points, so curves intersect correctly, not their chords),
        // several for a circle arc (plus its whole circle for prolonging).
        const shapeOf = (lname: string, l: LineDef): LineShape | string => {
          if (l.circleDefinition) {
            const arc = resolveArc(l.circleDefinition, points, evalLength);
            return "error" in arc ? `circle arc "${lname}": ${arc.error}` : { segs: arc.segs, circle: arc.circle };
          }
          const refs = l.linePointReferences!;
          const missing = refs.filter((r) => !points[r]);
          if (missing.length) return `Unresolved point(s) for line "${lname}": ${[...new Set(missing)].join(", ")}`;
          return { segs: [refs.map((r) => ({ x: points[r].x, y: points[r].y })) as unknown as Bezier] };
        };
        const sh1 = shapeOf(l1name, l1);
        if (typeof sh1 === "string") { errors[`point ${name}`] = sh1; continue; }
        const sh2 = shapeOf(l2name, l2);
        if (typeof sh2 === "string") { errors[`point ${name}`] = sh2; continue; }

        const crossings = crossLineShapes(sh1, sh2);
        if (crossings.length === 0) {
          // The drawn lines don't cross: an arc is prolonged along its circle,
          // a Bézier line along the tangent at its end closer to the other line
          // (straight lines → their infinite extension, as before).
          const hit = intersectProlongedShapes(sh1, sh2);
          if (hit) {
            points[name] = { x: hit.x, y: hit.y, pointType: pd.pointType, position: pd.position };
          } else {
            errors[`point ${name}`] =
              `Lines "${l1name}" and "${l2name}" do not intersect, not even prolonged (parallel end tangents, zero length, or the prolonged line misses the circle)`;
          }
        } else {
          // A point definition yields a single location; take the first crossing.
          if (crossings.length > 1) {
            errors[`point ${name} (note)`] =
              `Lines "${l1name}" and "${l2name}" cross ${crossings.length} times; using the first.`;
          }
          const { x, y } = crossings[0];
          points[name] = { x, y, pointType: pd.pointType, position: pd.position };
        }
      } else if (gf.func === "lotPointOnLineAtDistance") {
        // f:lotPointOnLineAtDistance(line, distanceAlongLine, distanceFromLine)
        // Drops a perpendicular ("Lot") onto `line` at the point that lies
        // `distanceAlongLine` (arc length, in cm) from the line's start point,
        // then returns the point `distanceFromLine` (cm) away along that
        // perpendicular. Positive offsets lie 90° counter-clockwise from the
        // line's start→end direction; negative offsets lie on the other side.
        if (gf.args.length !== 3) {
          errors[`point ${name}`] =
            `lotPointOnLineAtDistance requires 3 arguments (line, distanceAlongLine, distanceFromLine), got ${gf.args.length}`;
          continue;
        }
        const [lineName, alongExpr, offsetExpr] = gf.args;
        const line = part.lines[lineName];
        if (!line) { errors[`point ${name}`] = `Unknown line "${lineName}"`; continue; }
        if (!line.linePointReferences) { errors[`point ${name}`] = `lotPointOnLineAtDistance does not support the circle arc "${lineName}" yet`; continue; }

        const refs = line.linePointReferences;
        const missing = refs.filter((r) => !points[r]);
        if (missing.length) {
          errors[`point ${name}`] = `Unresolved point(s) for line "${lineName}": ${[...new Set(missing)].join(", ")}`;
          continue;
        }
        const bez = refs.map((r) => ({ x: points[r].x, y: points[r].y })) as unknown as Bezier;

        // The two distances are full formulas — resolve sibling-point refs then
        // evaluate against measurements + locals, exactly like x/y formulas.
        let along: number;
        let offset: number;
        try {
          along = evalFormula(parser, inlinePointRefs(alongExpr, points), fullScope);
        } catch (err) {
          errors[`point ${name}`] = `Cannot evaluate distance-along-line "${alongExpr}": ${(err as Error).message}`;
          continue;
        }
        try {
          offset = evalFormula(parser, inlinePointRefs(offsetExpr, points), fullScope);
        } catch (err) {
          errors[`point ${name}`] = `Cannot evaluate distance-from-line "${offsetExpr}": ${(err as Error).message}`;
          continue;
        }

        const foot = pointAlongBezier(bez, along);
        if (foot.total === 0) {
          errors[`point ${name}`] = `Line "${lineName}" has zero length; cannot create a perpendicular`;
          continue;
        }
        if (!foot.point || !foot.tangent) {
          errors[`point ${name}`] =
            `Distance ${along} along line "${lineName}" is outside the line (length ${foot.total.toFixed(4)})`;
          continue;
        }
        const tlen = Math.hypot(foot.tangent.x, foot.tangent.y);
        if (tlen === 0) {
          errors[`point ${name}`] = `Line "${lineName}" has no direction at distance ${along}; cannot orient the perpendicular`;
          continue;
        }
        // Unit tangent, then rotate 90° CCW to get the perpendicular direction.
        const ux = foot.tangent.x / tlen;
        const uy = foot.tangent.y / tlen;
        const x = foot.point.x - uy * offset;
        const y = foot.point.y + ux * offset;
        points[name] = { x, y, pointType: pd.pointType, position: pd.position };
      } else if (PROLONG_FUNCS.has(gf.func)) {
        // f:prolongLineToReachLength(L, d, e)   (old name:
        // prolongStraightLineToReachLength, same behaviour)
        // Extends the line L until it is d cm long and returns the new end
        // point. e chooses the end that is extended: "EP" (default; beyond the
        // end point, the start point stays) or "SP" (beyond the start point,
        // the end point stays). e may be a formula that yields SP or EP, e.g.
        // if(hAbn < 4.5, SP, EP). The line itself is unchanged.
        //  - The line's length is its arc length (= the chord when straight).
        //  - Beyond it, the extension is straight, in the line's direction at
        //    that end: the line through the end point and its Bézier control
        //    point (C2→EP, or C1→SP). If that control point coincides with the
        //    end (e.g. a straight [A,A,B,B]), the next one is used, then the
        //    other end point.
        //  - A d shorter than the line gives the point ON the line at arc
        //    length d from the fixed end.
        // f:prolongLineToAddLength(L, a, e) is the same with d = length of L + a
        // (a < 0 shortens: the point lies on L, |a| before the extended end).
        const fn = gf.func;
        const addMode = PROLONG_ADD_FUNCS.has(fn);
        if (gf.args.length < 2 || gf.args.length > 3) {
          errors[`point ${name}`] = `${fn} requires 2 or 3 arguments (line, ${addMode ? "added length" : "length"}, SP|EP), got ${gf.args.length}`;
          continue;
        }
        const [lineArg, lengthExpr, endExpr = "EP"] = gf.args;
        const lineName = resolveLineName(lineArg, part);
        if (!lineName) { errors[`point ${name}`] = `Unknown line "${lineArg}"`; continue; }
        const refs = part.lines[lineName].linePointReferences;
        if (!refs) { errors[`point ${name}`] = `${fn} does not support the circle arc "${lineName}" yet`; continue; }
        const missing = refs.filter((r) => !points[r]);
        if (missing.length) {
          errors[`point ${name}`] = `Unresolved point(s) for line "${lineName}": ${[...new Set(missing)].join(", ")}`;
          continue;
        }
        const bez = refs.map((r) => ({ x: points[r].x, y: points[r].y })) as unknown as Bezier;

        let value: number;
        try {
          value = evalFormula(parser, inlinePointRefs(excelFormula(lengthExpr), points), fullScope);
        } catch (err) {
          errors[`point ${name}`] = `Cannot evaluate ${addMode ? "added length" : "length"} "${lengthExpr}": ${(err as Error).message}`;
          continue;
        }

        // e: SP / EP, written plainly, quoted, or as a formula yielding them.
        let end: string;
        try {
          const e = inlinePointRefs(excelFormula(endExpr), points);
          const scope = { ...fullScope, SP: "SP", EP: "EP" } as unknown as Measurements;
          end = String(parser.parse(e).evaluate(scope)).trim().toUpperCase();
        } catch (err) {
          errors[`point ${name}`] = `Cannot evaluate end "${endExpr}": ${(err as Error).message}`;
          continue;
        }
        if (end !== "SP" && end !== "EP") {
          errors[`point ${name}`] = `${fn}: the end must be SP or EP, got "${end}"`;
          continue;
        }

        // Orient the curve so it runs from the fixed end to the extended end.
        const run: Bezier = end === "EP" ? bez : [bez[3], bez[2], bez[1], bez[0]];
        const tip = run[3];
        const arc = pointAlongBezier(run, 0).total;
        if (arc === 0) {
          errors[`point ${name}`] = `Line "${lineName}" has zero length; it has no direction to prolong`;
          continue;
        }
        const length = addMode ? arc + value : value;
        if (length < 0) {
          errors[`point ${name}`] = addMode
            ? `${fn}: shortening by ${-value} is more than the length of line "${lineName}" (${arc.toFixed(4)})`
            : `${fn}: the length must not be negative (got ${value})`;
          continue;
        }
        if (length <= arc) {
          // On the line itself, arc length `length` from the fixed end.
          const on = pointAlongBezier(run, length).point!;
          points[name] = { x: on.x, y: on.y, pointType: pd.pointType, position: pd.position };
          continue;
        }
        // Straight extension beyond the tip, along control point → tip.
        const eps = 1e-9 * Math.max(1, arc);
        const from = [run[2], run[1], run[0]].find((p) => Math.hypot(tip.x - p.x, tip.y - p.y) > eps)!;
        const dx = tip.x - from.x;
        const dy = tip.y - from.y;
        const dlen = Math.hypot(dx, dy);
        const extra = length - arc;
        const x = tip.x + (dx / dlen) * extra;
        const y = tip.y + (dy / dlen) * extra;
        points[name] = { x, y, pointType: pd.pointType, position: pd.position };
      } else if (gf.func === "isMatchPoint") {
        // f:isMatchPoint(name): the match point of that name, defined in
        // another loaded part by a point with "isMatchPoint": "name".
        const mp = (gf.args[0] ?? "").replace(/^["']|["']$/g, "").trim();
        if (gf.args.length !== 1 || !mp) {
          errors[`point ${name}`] = `isMatchPoint requires 1 argument (the match point name), got ${gf.args.length}`;
          continue;
        }
        const p = Object.prototype.hasOwnProperty.call(matchPoints, mp) ? matchPoints[mp] : undefined;
        if (!p) {
          errors[`point ${name}`] = `Match point "${mp}" is not defined by a loaded part (a point with "isMatchPoint": "${mp}")`;
          continue;
        }
        points[name] = { x: p.x, y: p.y, pointType: pd.pointType, position: pd.position };
      } else {
        errors[`point ${name}`] = `Unknown geometric function "f:${gf.func}"`;
      }
      continue;
    }

    // ── Formula-based point ─────────────────────────────────────────────────
    const { x: xExpr, y: yExpr, pointType, position } = pd;
    if (typeof xExpr !== "string" || typeof yExpr !== "string") {
      errors[`point ${name}`] = `Malformed point definition ${JSON.stringify(pd)} — expected { x, y } strings or an "x&y" geometric function`;
      continue;
    }
    let x: number | undefined;
    let y: number | undefined;
    try {
      x = evalFormula(parser, inlinePointRefs(xExpr, points), fullScope);
    } catch (err) {
      errors[`point ${name} → x`] = `Cannot evaluate x = "${xExpr}": ${(err as Error).message}`;
    }
    try {
      y = evalFormula(parser, inlinePointRefs(yExpr, points), fullScope);
    } catch (err) {
      errors[`point ${name} → y`] = `Cannot evaluate y = "${yExpr}": ${(err as Error).message}`;
    }
    if (x !== undefined && y !== undefined) {
      points[name] = { x, y, pointType, position };
    }
  }

  for (const [name, line] of Object.entries(part.lines)) {
    // A line may be gated by a visibility condition. When it evaluates false the
    // line is omitted entirely (no path, no point-resolution errors) — it is
    // intentionally absent. A condition that fails to evaluate is reported and
    // the line is left out, since we can't confirm it should be shown.
    // Both `condition` and `conditionForLineToBeDisplayed` gate it; every
    // one that is defined must be true.
    let visible = true;
    let failed = false;
    for (const { key, expr } of lineConditions(line)) {
      try {
        if (!evalCondition(parser, expr, points, fullScope)) { visible = false; break; }
      } catch (err) {
        errors[`line ${name} → ${key}`] = `Cannot evaluate ${key} "${expr}": ${(err as Error).message}`;
        failed = true;
        break;
      }
    }
    if (failed || !visible) continue;

    if (line.circleDefinition) {
      // Circle arc: one cubic per ≤ 30°, keyed L2, L2#2, … (like fragments).
      const arc = resolveArc(line.circleDefinition, points, evalLength);
      if ("error" in arc) {
        errors[arc.key ? `line ${name} → ${arc.key}` : `line ${name}`] = arc.error;
        continue;
      }
      if (arc.note) errors[`line ${name} (note)`] = arc.note;
      arc.segs.forEach((b, i) => {
        const key = i === 0 ? name : `${name}#${i + 1}`;
        lineTypes[key] = line.lineType;
        paths[key] = `M ${b[0].x} ${b[0].y} C ${b[1].x} ${b[1].y} ${b[2].x} ${b[2].y} ${b[3].x} ${b[3].y}`;
      });
      continue;
    }

    lineTypes[name] = line.lineType;
    const refs = line.linePointReferences ?? [];
    const missing = refs.filter((r) => !(r in points));
    if (missing.length > 0) {
      errors[`line ${name}`] = `Unknown / unresolved point(s): ${[...new Set(missing)].join(", ")}`;
      continue;
    }
    const [p0, c1, c2, p3] = refs.map((r) => points[r]);
    paths[name] = `M ${p0.x} ${p0.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${p3.x} ${p3.y}`;
  }

  // Circles: centre = a named point, radius = a formula (may use variables and
  // point(NAME->x|y) references), optional visibility condition like lines.
  const circles: Record<string, ResolvedCircle> = {};
  for (const [name, c] of Object.entries(part.circles ?? {})) {
    if (typeof c.condition === "string" && c.condition.trim() !== "") {
      let visible: boolean;
      try {
        visible = evalCondition(parser, c.condition, points, fullScope);
      } catch (err) {
        errors[`circle ${name} → condition`] = `Cannot evaluate condition "${c.condition}": ${(err as Error).message}`;
        continue;
      }
      if (!visible) continue;
    }
    const center = points[c.centerPoint];
    if (!center) {
      errors[`circle ${name}`] = `Unknown / unresolved centre point: ${c.centerPoint}`;
      continue;
    }
    let r: number;
    try {
      r = evalFormula(parser, inlinePointRefs(String(c.radius), points), fullScope);
    } catch (err) {
      errors[`circle ${name}`] = `Cannot evaluate radius "${c.radius}": ${(err as Error).message}`;
      continue;
    }
    if (!Number.isFinite(r) || r <= 0) {
      errors[`circle ${name}`] = `Radius must be a positive number (got ${r})`;
      continue;
    }
    circles[name] = { cx: center.x, cy: center.y, r, lineType: c.lineType };
  }

  const coords = Object.values(points);
  const bbox = boundsWithCircles(
    coords.length === 0
      ? null
      : {
          minX: Math.min(...coords.map((p) => p.x)),
          minY: Math.min(...coords.map((p) => p.y)),
          maxX: Math.max(...coords.map((p) => p.x)),
          maxY: Math.max(...coords.map((p) => p.y)),
        },
    circles
  );

  return {
    points, paths, lineTypes, localValues: localScope, bbox, errors,
    ...(Object.keys(circles).length ? { circles } : {}),
  };
}

// ── Multi-part merge ──────────────────────────────────────────────────────────
// Several pattern parts share one coordinate space and are drawn on the same
// plot. We merge their individually-evaluated geometries into one result so a
// single <PatternSvg> can render them with a common viewBox.
//
// Different parts may legitimately reuse the same point/line names (e.g. two
// parts each have a point "1"). To keep them distinct we prefix every key with
// the part id when more than one part is present — but only then, so a single
// loaded part behaves exactly as before. `pointLabels` maps each (possibly
// prefixed) point key back to its bare name for display.

export interface MergedGeometry extends GeometryResult {
  pointLabels: Record<string, string>;
}

export function mergeGeometries(
  items: { id: string; geometry: GeometryResult | null }[]
): MergedGeometry {
  const points: Record<string, ResolvedPoint> = {};
  const paths: Record<string, string> = {};
  const lineTypes: Record<string, string | undefined> = {};
  const localValues: Record<string, number> = {};
  const errors: Record<string, string> = {};
  const pointLabels: Record<string, string> = {};
  let bbox: GeometryResult["bbox"] = null;

  const present = items.filter((it) => it.geometry);
  const multi = present.length > 1;

  for (const { id, geometry } of present) {
    const g = geometry!;
    const kPfx = multi ? `${id}::` : "";
    const ePfx = multi ? `${id}.` : "";
    for (const [k, v] of Object.entries(g.points)) {
      points[kPfx + k] = v;
      pointLabels[kPfx + k] = k;
    }
    for (const [k, v] of Object.entries(g.paths)) paths[kPfx + k] = v;
    for (const [k, v] of Object.entries(g.lineTypes)) lineTypes[kPfx + k] = v;
    for (const [k, v] of Object.entries(g.localValues)) localValues[ePfx + k] = v;
    // Errors always name their part, so the user can find the failing key.
    for (const [k, v] of Object.entries(g.errors)) errors[`${id} › ${k}`] = v;
    if (g.bbox) {
      bbox = bbox
        ? {
            minX: Math.min(bbox.minX, g.bbox.minX),
            minY: Math.min(bbox.minY, g.bbox.minY),
            maxX: Math.max(bbox.maxX, g.bbox.maxX),
            maxY: Math.max(bbox.maxY, g.bbox.maxY),
          }
        : g.bbox;
    }
  }

  return { points, paths, lineTypes, localValues, bbox, errors, pointLabels };
}
