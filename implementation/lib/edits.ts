// Pattern edit model.
//
// A "pattern" is a combination of pattern parts loaded together, plus an ordered
// sequence of edits the user has applied to them. Edits are stored as data (an
// event log), not baked into geometry, so they can be:
//   • replayed on top of freshly-evaluated geometry whenever measurements change,
//   • undone by dropping the last entry and replaying,
//   • serialized into a pattern file and restored later.
//
// This file is the single extension point for new edit kinds. Today only
// "translate" (move a part) exists; a future "split" (cut a part along a line)
// will be added as another variant of PatternEdit and another branch in
// applyEditsToGeometry — the surrounding machinery (history, undo, persistence,
// per-part rendering) does not need to change.

import { boundsWithCircles, type GeometryResult, type ResolvedCircle } from "./geometry";

/** Apply f to every circle (keeps the names). */
function mapCircles(
  circles: Record<string, ResolvedCircle>,
  f: (c: ResolvedCircle) => ResolvedCircle
): Record<string, ResolvedCircle> {
  return Object.fromEntries(Object.entries(circles).map(([k, c]) => [k, f(c)]));
}
import { splitGeometry, resolveAnchorPoint, mergeGeometryPair, type CutBow, type SplitAnchor } from "./split";
import { allowanceTypeOf, type AllowanceType, type LineSpec, type LineType, type MergeMarker } from "./types";
import { smoothGeometry } from "./smooth";
import { deleteLineFromGeometry } from "./deleteLine";
import { drawLineOnGeometry, type DrawLineEdit } from "./drawLine";
import { applyMovePoint, type MovePointEdit } from "./movePoint";
import { resolveRelativeMove, type RelativeMove } from "./relativeMove";
import { partContains, pinDelta, refPoint } from "./pin";
import { evaluateDefinedPart, measureValues, type PartMeasure } from "./definePart";
import type { Measurements, PartDef } from "./types";

/** A single, undoable edit applied to one part or (after a split) a sub-piece,
 *  identified by its piece id (`file`, or `file_1`, `file_2`, … after cuts).
 *
 *  `split` cuts one piece into two along a curve between two boundary anchors.
 *  The anchors are stored *parametrically* (boundary line name + parameter t)
 *  and the optional `bow` is chord-relative, so the cut survives measurement
 *  changes rather than floating off the reshaped outline. */
export type PatternEdit =
  /** Move a piece. `dx/dy` is the absolute shift; if `rel` is set, replay
   *  instead places the piece relative to the anchored nearest other part
   *  (so lines moved next to each other stay together after a resize), and
   *  falls back to dx/dy if that part or a line is gone. */
  | { type: "translate"; part: string; dx: number; dy: number; rel?: RelativeMove }
  | { type: "split"; part: string; from: SplitAnchor; to: SplitAnchor; bow?: CutBow }
  | { type: "rotate"; part: string; center: SplitAnchor; angle: number }
  | { type: "merge"; partA: string; lineA: string; partB: string; lineB: string }
  /** Specify one line of a piece: its line type (which determines the
   *  allowance type, e.g. "fold" → "fold-no-allowance") and optional merge
   *  marker. Later lineSpec edits on the same line override earlier ones.
   *  Older pattern files have only `allowance` (one of seam / maxi- / mini-
   *  allowance-hem), which is read as the line type of the same name. */
  | {
      type: "lineSpec";
      part: string;
      line: string;
      lineType?: LineType;
      allowance: AllowanceType;
      marker: MergeMarker | null;
    }
  /** Replace ≥ 2 consecutive outline lines of a piece by one fitted cubic
   *  (re-fitted on every replay, so it follows measurement changes). */
  | { type: "smooth"; part: string; lines: string[] }
  /** Give a piece a display name (used on the plot and in the printout).
   *  An empty name removes it, so the piece id is shown again. */
  | { type: "rename"; part: string; name: string }
  /** Define a NEW part (id `part`) from a JSON part definition whose formulas
   *  may use the measurements d_1, d_2, … (see lib/definePart.ts). Placed with
   *  its top-left corner at `at`. */
  | {
      type: "definePart";
      part: string;
      def: PartDef;
      measures: PartMeasure[];
      at: { x: number; y: number };
      name?: string;
    }
  /** Delete a piece (any kind: loaded part, cut piece, merged or defined
   *  part). Undoable like every edit — undo brings it back. */
  | { type: "delete"; part: string }
  /** Delete one line of a piece (any line type). `line` is the picked path
   *  key; connected keys of the same line (e.g. the segments of a circle arc)
   *  go with it (lib/deleteLine.ts). Skipped if the piece lacks the line. */
  | { type: "deleteLine"; part: string; line: string }
  /** Draw a new line (cubic Bézier) between two anchors on lines of a piece
   *  (lib/drawLine.ts). Skipped if an anchor's line is missing. */
  | DrawLineEdit
  /** Move a start/end point of visible lines (lib/movePoint.ts), with the
   *  offset scaled by the attached lines' growth depending on `mode`. */
  | MovePointEdit
  /** Pin a part (e.g. a button hole) to its host part: it is re-placed
   *  relative to `anchor` on the host (+ `offset`) on every replay, and
   *  moves/rotations of either part apply to the whole combination. */
  | { type: "pin"; part: string; host: string; anchor: SplitAnchor | null; offset: { x: number; y: number } }
  /** Release a pin. */
  | { type: "unpin"; part: string };

/** The line spec a lineSpec edit sets. The allowance is always derived from
 *  the line type, so a "fold" line can never carry a seam allowance. */
function lineSpecFromEdit(e: Extract<PatternEdit, { type: "lineSpec" }>): LineSpec {
  const lineType: LineType = e.lineType ?? (e.allowance as LineType); // legacy: allowance name == line type
  return { lineType, allowance: allowanceTypeOf(lineType), marker: e.marker };
}

/** On-disk pattern format. `parts` lists the part files to load together;
 *  `edits` is the ordered history applied to them. */
export interface PatternFile {
  version: 1;
  /** Display title of the pattern (shown on the start page, the canvas page
   *  and in the PDF). Optional; the file name is used when absent. */
  name?: string;
  parts: string[];
  edits: PatternEdit[];
}

export function buildPattern(parts: string[], edits: PatternEdit[], name?: string): PatternFile {
  return { version: 1, ...(name ? { name } : {}), parts, edits };
}

/** Stable string used to detect unsaved changes to the current pattern. */
export function patternSignature(parts: string[], edits: PatternEdit[]): string {
  return JSON.stringify(buildPattern(parts, edits));
}

// ── Applying edits to resolved geometry ────────────────────────────────────────

/** Shift every coordinate in an SVG path "d" string by (dx, dy). Our paths are
 *  built solely from absolute M/C commands ("M x y C x y x y x y"), so the
 *  numbers alternate x, y, x, y… across the whole string. */
function shiftPathData(d: string, dx: number, dy: number): string {
  let i = 0;
  return d.replace(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g, (tok) => {
    const v = parseFloat(tok);
    const out = i % 2 === 0 ? v + dx : v + dy;
    i++;
    return String(out);
  });
}

function translateGeometry(g: GeometryResult, dx: number, dy: number): GeometryResult {
  const points: GeometryResult["points"] = {};
  for (const [k, p] of Object.entries(g.points)) {
    points[k] = { ...p, x: p.x + dx, y: p.y + dy };
  }
  const paths: GeometryResult["paths"] = {};
  for (const [k, d] of Object.entries(g.paths)) {
    paths[k] = shiftPathData(d, dx, dy);
  }
  const bbox = g.bbox
    ? {
        minX: g.bbox.minX + dx,
        minY: g.bbox.minY + dy,
        maxX: g.bbox.maxX + dx,
        maxY: g.bbox.maxY + dy,
      }
    : null;
  const circles = g.circles ? mapCircles(g.circles, (c) => ({ ...c, cx: c.cx + dx, cy: c.cy + dy })) : undefined;
  return { ...g, points, paths, bbox, ...(circles ? { circles } : {}) };
}

const NUM_RE = /-?\d*\.?\d+(?:[eE][-+]?\d+)?/g;

/** Rotate every (x, y) coordinate pair in a path "d" string about (cx, cy). */
function rotatePathData(d: string, cx: number, cy: number, cos: number, sin: number): string {
  const vals = (d.match(NUM_RE) ?? []).map(Number);
  const out = vals.slice();
  for (let i = 0; i + 1 < vals.length; i += 2) {
    const x = vals[i] - cx;
    const y = vals[i + 1] - cy;
    out[i] = cx + x * cos - y * sin;
    out[i + 1] = cy + x * sin + y * cos;
  }
  let i = 0;
  return d.replace(NUM_RE, () => String(out[i++]));
}

/** Rotate a whole geometry about (cx, cy) by `angle` radians (matches the SVG
 *  `rotate(deg cx cy)` used for the live preview). */
function rotateGeometry(g: GeometryResult, cx: number, cy: number, angle: number): GeometryResult {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const points: GeometryResult["points"] = {};
  for (const [k, p] of Object.entries(g.points)) {
    const x = p.x - cx;
    const y = p.y - cy;
    points[k] = { ...p, x: cx + x * cos - y * sin, y: cy + x * sin + y * cos };
  }
  const paths: GeometryResult["paths"] = {};
  for (const [k, d] of Object.entries(g.paths)) paths[k] = rotatePathData(d, cx, cy, cos, sin);

  // Rotation is not axis-aligned, so recompute the bbox from the rotated coords.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
  for (const d of Object.values(paths)) {
    const vals = (d.match(NUM_RE) ?? []).map(Number);
    for (let i = 0; i + 1 < vals.length; i += 2) {
      any = true;
      minX = Math.min(minX, vals[i]); maxX = Math.max(maxX, vals[i]);
      minY = Math.min(minY, vals[i + 1]); maxY = Math.max(maxY, vals[i + 1]);
    }
  }
  const circles = g.circles
    ? mapCircles(g.circles, (c) => {
        const x = c.cx - cx, y = c.cy - cy;
        return { ...c, cx: cx + x * cos - y * sin, cy: cy + x * sin + y * cos };
      })
    : undefined;
  const bbox = boundsWithCircles(any ? { minX, minY, maxX, maxY } : g.bbox, circles);
  return { ...g, points, paths, bbox, ...(circles ? { circles } : {}) };
}

/**
 * Replay an edit sequence on top of a part's freshly-evaluated geometry.
 * `edits` should already be filtered to the part in question (callers pass the
 * subset whose `part` matches). Unknown edit types are ignored so older/newer
 * pattern files degrade gracefully.
 *
 * Note: this collapses translations into one net offset; it does NOT handle
 * splits (which turn one part into several pieces). Use `applyEditsToPart` for
 * the piece-aware replay.
 */
export function applyEditsToGeometry(
  geometry: GeometryResult,
  edits: PatternEdit[]
): GeometryResult {
  // Translations compose into a single net offset.
  let dx = 0;
  let dy = 0;
  for (const e of edits) {
    if (e.type === "translate") {
      dx += e.dx;
      dy += e.dy;
    }
  }
  return dx === 0 && dy === 0 ? geometry : translateGeometry(geometry, dx, dy);
}

/** One renderable piece of a loaded part. Before any split there is a single
 *  piece with the root id; each split replaces one piece with its N children
 *  `id_1` … `id_N` (so cutting `partA_2` again yields `partA_2_1`, …). A merge
 *  of two pieces yields `idA&idB`. */
export interface PartPiece {
  id: string;
  geometry: GeometryResult;
  /** Display name set by a `rename` edit (or inherited); absent → show `id`. */
  name?: string;
  /** Id of the part this one is pinned to (see the "pin" edit). */
  pinnedTo?: string;
  /** Pinned via "pinned_to_matchpoint": forms ONE outline with its host for
   *  the seam allowance (lib/joinedOutline.ts). Kept while the pin lasts. */
  joined?: boolean;
}

/** The label to show for a piece: its display name, else its id. */
export function pieceLabel(p: { id: string; name?: string }): string {
  return p.name || p.id;
}

/** Id of the n-th (1-based) child created by cutting piece `parentId`. */
export function childPartId(parentId: string, n: number): string {
  return `${parentId}_${n}`;
}

const DERIVED_SUFFIX_RE = /^\d+(?:_\d+)*$/;

/** True if piece `pieceId` is the part `partId` itself, was derived from it by
 *  cuts (`partId_1`, `partId_2_1`, …), or is a merge involving such a piece.
 *  Part file names may themselves contain "_", so only purely numeric `_n`
 *  suffixes count as derived. */
export function belongsToPart(pieceId: string, partId: string): boolean {
  return pieceId.split("&").some(
    (c) =>
      c === partId ||
      (c.startsWith(partId + "_") && DERIVED_SUFFIX_RE.test(c.slice(partId.length + 1)))
  );
}

/** The loaded part file a (possibly derived) piece id belongs to, e.g.
 *  "skirt_2_1" → "skirt". The longest matching file name wins (for a merged
 *  piece: whichever involved file is longest). Returns null if none matches. */
export function rootPartOf(id: string, loadedFiles: readonly string[]): string | null {
  let best: string | null = null;
  for (const f of loadedFiles) {
    if (belongsToPart(id, f) && (best == null || f.length > best.length)) best = f;
  }
  return best;
}

/** Convert piece ids from the legacy letter scheme (`skirt#A#B`, `a#A&b#B`) to
 *  the numeric one (`skirt_1_2`, `a_1&b_2`). Ids already in the new form pass
 *  through unchanged, so this is safe to run on every load. */
export function migratePieceId(id: string): string {
  return id.replace(/#([A-Z])/g, (_, L: string) => `_${L.charCodeAt(0) - 64}`);
}

/** Migrate a whole edit history to the numeric piece-id scheme. */
export function migrateEdits(edits: PatternEdit[]): PatternEdit[] {
  return edits.map((e) =>
    e.type === "merge"
      ? { ...e, partA: migratePieceId(e.partA), partB: migratePieceId(e.partB) }
      : { ...e, part: migratePieceId(e.part) }
  );
}

/**
 * Global piece-aware replay: apply the whole ordered edit history on top of all
 * loaded parts' base geometries at once, yielding the current set of pieces.
 *
 * Edits are processed in commit order against a shared piece map, so they can
 * interleave and reference pieces produced by earlier edits:
 *  • translate/rotate transform a piece in place,
 *  • split replaces one piece with its N children (`id_1` … `id_N`),
 *  • merge combines two pieces into one (`idA&idB`),
 *  • definePart adds a new piece evaluated from its JSON definition,
 *  • delete removes a piece.
 * An edit whose target piece(s) are missing, or that can't be applied to the
 * current geometry, is skipped (graceful degradation, like unknown edit types).
 * `vars` (body measurements etc.) is the formula scope for defined parts.
 */
/** `applied` (optional, filled in): applied[i] is false if edit i was skipped
 *  (its piece / line is missing, the cut is degenerate, …), i.e. it currently
 *  has no effect. Used by the edit-history list. */
export function applyPatternEdits(
  bases: PartPiece[],
  edits: PatternEdit[],
  vars: Measurements = {},
  applied?: boolean[]
): PartPiece[] {
  const pieces = new Map<string, GeometryResult>();
  for (const b of bases) pieces.set(b.id, b.geometry);
  // Display names by piece id. Cut children inherit "<name> (n)", a merge
  // "<A> + <B>" (falling back to ids) when either side is named.
  const names = new Map<string, string>();
  for (const b of bases) if (b.name) names.set(b.id, b.name);
  // Pins: pinned part → host. A "combination" is a host with everything pinned
  // to it (transitively); moves/rotations apply to the whole combination.
  const pins = new Map<string, string>();
  // Pins given with the base pieces (e.g. "pinned_to_matchpoint" in the JSON).
  for (const b of bases) if (b.pinnedTo && b.pinnedTo !== b.id) pins.set(b.id, b.pinnedTo);
  const joinedIds = new Set(bases.filter((b) => b.joined && b.pinnedTo).map((b) => b.id));
  const rootOf = (id: string): string => {
    let cur = id;
    for (let guard = 0; pins.has(cur) && guard < 1000; guard++) cur = pins.get(cur)!;
    return cur;
  };
  const groupOf = (id: string): string[] => {
    const root = rootOf(id);
    return [...pieces.keys()].filter((k) => rootOf(k) === root);
  };
  // The part plus everything (transitively) pinned to it.
  const subtreeOf = (id: string): string[] =>
    [...pieces.keys()].filter((k) => {
      let cur: string | undefined = k;
      for (let guard = 0; cur && guard < 1000; guard++) {
        if (cur === id) return true;
        cur = pins.get(cur);
      }
      return false;
    });
  const shift = (ids: string[], dx: number, dy: number) => {
    for (const id of ids) {
      const g = pieces.get(id);
      if (g) pieces.set(id, translateGeometry(g, dx, dy));
    }
  };
  // When a host is replaced (cut/merge), re-pin its pinned parts: to the new
  // piece containing their reference point, else to the given fallback.
  const repinChildrenOf = (oldIds: string[], newIds: string[], fallback?: string) => {
    for (const [child, host] of [...pins.entries()]) {
      if (!oldIds.includes(host)) continue;
      const ref = pieces.get(child) ? refPoint(pieces.get(child)!) : null;
      const into = (ref && newIds.find((n) => partContains(pieces.get(n)!, ref))) || fallback;
      if (into) pins.set(child, into);
      else pins.delete(child);
    }
  };

  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    if (applied) applied[i] = false;
    if (e.type === "translate") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const other = e.rel ? pieces.get(e.rel.other) : undefined;
      const d = (e.rel && other && resolveRelativeMove(g, other, e.rel)) || { dx: e.dx, dy: e.dy };
      shift(groupOf(e.part), d.dx, d.dy);
    } else if (e.type === "split") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const halves = splitGeometry(g, e.from, e.to, e.bow);
      if (!halves) continue; // leave the piece intact if the cut can't apply
      // Never overwrite an unrelated piece that already carries a child's id
      // (e.g. a separately loaded part file literally named "partA_1").
      const ids = halves.map((_, i) => childPartId(e.part, i + 1));
      if (ids.some((id) => pieces.has(id))) continue;
      pieces.delete(e.part);
      halves.forEach((h, i) => pieces.set(ids[i], h.geometry));
      // The cut part's own pin passes to all its pieces; parts pinned to it go
      // to the piece they lie in.
      const ownHost = pins.get(e.part);
      pins.delete(e.part);
      if (ownHost) ids.forEach((id) => pins.set(id, ownHost));
      repinChildrenOf([e.part], ids);
      const parentName = names.get(e.part);
      names.delete(e.part);
      if (parentName) ids.forEach((id, i) => names.set(id, `${parentName} (${i + 1})`));
    } else if (e.type === "rotate") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const c = resolveAnchorPoint(g, e.center);
      if (!c) continue; // center line gone → leave the piece unrotated
      for (const id of groupOf(e.part)) {
        const gi = pieces.get(id);
        if (gi) pieces.set(id, rotateGeometry(gi, c.x, c.y, e.angle));
      }
    } else if (e.type === "merge") {
      const gA = pieces.get(e.partA);
      const gB = pieces.get(e.partB);
      if (!gA || !gB) continue;
      const merged = mergeGeometryPair(gA, e.lineA, gB, e.lineB);
      if (!merged) continue;
      pieces.delete(e.partA);
      pieces.delete(e.partB);
      const mergedId = `${e.partA}&${e.partB}`;
      pieces.set(mergedId, merged);
      const ownHost = pins.get(e.partA) ?? pins.get(e.partB);
      pins.delete(e.partA);
      pins.delete(e.partB);
      if (ownHost && ownHost !== mergedId) pins.set(mergedId, ownHost);
      repinChildrenOf([e.partA, e.partB], [], mergedId);
      const nA = names.get(e.partA), nB = names.get(e.partB);
      names.delete(e.partA);
      names.delete(e.partB);
      if (nA || nB) names.set(mergedId, `${nA ?? e.partA} + ${nB ?? e.partB}`);
    } else if (e.type === "smooth") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const sm = smoothGeometry(g, e.lines);
      if (!sm) continue; // lines no longer consecutive/present → skip
      pieces.set(e.part, sm);
    } else if (e.type === "lineSpec") {
      const g = pieces.get(e.part);
      if (!g || !(e.line in g.paths)) continue; // line gone → nothing to specify
      const spec = lineSpecFromEdit(e);
      // "marker" also changes the display type (dotted, out of the outline);
      // another type afterwards restores the previous one (a line that is a
      // marker in the part JSON becomes a seam).
      const lineTypes = { ...g.lineTypes };
      const before = { ...g.lineTypesBeforeMarker };
      if (spec.lineType === "marker") {
        if (lineTypes[e.line] !== "marker") before[e.line] = lineTypes[e.line];
        lineTypes[e.line] = "marker";
      } else if (lineTypes[e.line] === "marker") {
        lineTypes[e.line] = e.line in before ? before[e.line] : "seam";
        delete before[e.line];
      }
      pieces.set(e.part, {
        ...g,
        lineTypes,
        lineTypesBeforeMarker: before,
        lineSpecs: { ...g.lineSpecs, [e.line]: spec },
      });
    } else if (e.type === "rename") {
      if (!pieces.has(e.part)) continue;
      const name = e.name.trim();
      if (name) names.set(e.part, name);
      else names.delete(e.part);
    } else if (e.type === "definePart") {
      if (pieces.has(e.part)) continue; // id taken → skip rather than overwrite
      // Relative measurements are re-measured on the pieces as they are at
      // this point of the history.
      const values = measureValues(e.measures, pieces);
      const g = evaluateDefinedPart(e.def, values, vars, e.at);
      if (!g) continue;
      pieces.set(e.part, g);
      if (e.name?.trim()) names.set(e.part, e.name.trim());
    } else if (e.type === "delete") {
      const had = pieces.has(e.part);
      pieces.delete(e.part);
      names.delete(e.part);
      pins.delete(e.part);
      for (const [child, host] of [...pins.entries()]) if (host === e.part) pins.delete(child);
      if (!had) continue;
    } else if (e.type === "movePoint") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const next = applyMovePoint(g, e);
      if (!next) continue; // anchor line gone → skip
      pieces.set(e.part, next);
    } else if (e.type === "drawLine") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const next = drawLineOnGeometry(g, e);
      if (!next) continue; // anchor line gone → skip
      pieces.set(e.part, next);
    } else if (e.type === "deleteLine") {
      const g = pieces.get(e.part);
      if (!g) continue;
      const next = deleteLineFromGeometry(g, e.line);
      if (!next) continue; // line gone → skip
      pieces.set(e.part, next);
    } else if (e.type === "pin") {
      const child = pieces.get(e.part);
      const host = pieces.get(e.host);
      if (!child || !host || e.part === e.host) continue;
      if (subtreeOf(e.part).includes(e.host)) continue; // would create a cycle
      // Snap: re-place the pinned part (with whatever is pinned to it)
      // relative to the anchor on the host's current geometry.
      if (e.anchor) {
        const d = pinDelta(child, host, e.anchor, e.offset);
        if (d) shift(subtreeOf(e.part), d.dx, d.dy);
      }
      pins.set(e.part, e.host);
    } else if (e.type === "unpin") {
      if (!pins.has(e.part)) continue;
      pins.delete(e.part);
    }
    if (applied) applied[i] = true;
  }

  return [...pieces.entries()].map(([id, geometry]) => {
    const name = names.get(id);
    const pinnedTo = pins.get(id);
    return {
      id,
      geometry,
      ...(name ? { name } : {}),
      ...(pinnedTo && pieces.has(pinnedTo) ? { pinnedTo } : {}),
      ...(pinnedTo && pieces.has(pinnedTo) && joinedIds.has(id) ? { joined: true } : {}),
    };
  });
}
