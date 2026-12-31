// Domain model for cutavis pattern geometry.

/**
 * A point's coordinates are expressed as formulas (strings) in terms of
 * measurement variables, e.g. x: "margin + width", y: "margin".
 * They are evaluated by the geometry engine against a Measurements set.
 *
 * pointType controls visibility:
 *   "aux"    — shown only when the "show points" checkbox is on
 *   "marker" — always visible
 *
 * position is a label-placement hint for the SVG renderer:
 *   "top-right" | "top-left" | "bottom-right" | "bottom-left"
 */
export interface PointDef {
  /** Formula for x — required unless "x&y" is used. */
  x?: string;
  /** Formula for y — required unless "x&y" is used. */
  y?: string;
  /** Geometric function that yields both coordinates, e.g. "f:intersectLines(L1,L2)".
   *  When present, x and y are ignored. */
  "x&y"?: string;
  pointType?: string;
  position?: string;
  /** Makes this point a match point of that name: other loaded parts can
   *  place a point on it with "x&y": "f:isMatchPoint(<name>)". */
  isMatchPoint?: string;
}

/**
 * A line segment is a cubic Bézier defined by four point references:
 * [start, control1, control2, end]. A straight line simply repeats the
 * endpoints, e.g. ["A", "A", "B", "B"].
 */
export interface LineDef {
  /** "seam" | "hem" | "aux" — controls visibility and stroke style. */
  lineType?: string;
  /** Optional visibility gate. A formula (optionally prefixed with "if "),
   *  e.g. "if hAbn > 4.5". The line is drawn only when this evaluates truthy;
   *  when it evaluates false the line is omitted entirely. May reference
   *  measurements, local variables, and point(NAME->x|y) cross-references. */
  condition?: string;
  /** Same as `condition` (both must be true if both are given). A formula,
   *  or a JSON boolean / number. Missing = always displayed. */
  conditionForLineToBeDisplayed?: string | boolean | number;
  /** [start, c1, c2, end] of a cubic Bézier. Absent for a circle-arc line. */
  linePointReferences?: [string, string, string, string];
  /** Alternative to linePointReferences: an arc of a circle. */
  circleDefinition?: CircleArcDef;
  mergeLineAliasInOtherPartalPattern?: string;
  /** The length of this line defines a match variable of that name, usable by
   *  other parts that list it in `used_match_variables` (lib/matchVariables.ts). */
  definingMatchVariable?: string;
}

/** A line drawn as a circle arc: centre `centerPoint`, radius = distance to
 *  `radiusDefPoint`, starting there and running `lengthAlongCircle` cm (arc
 *  length, formula) in `circleDirection`: "right" / "clockwise" / "cw" or
 *  "left" / "counterclockwise" / "anticlockwise" / "ccw" (as seen on screen).
 *  Spellings accepted in the JSON: key names case-insensitive, plus
 *  `lenghtAlongCircle` and `cicleDirection`. */
export interface CircleArcDef {
  centerPoint: string;
  radiusDefPoint: string;
  circleDirection: string;
  lengthAlongCircle: string;
}

/** A circle around a named point. `radius` is a formula (like point
 *  coordinates); `condition` gates it like a line's condition. Circles are
 *  markings: they are drawn and printed but are not part of the outline (no
 *  seam allowance). */
export interface CircleDef {
  /** "seam" | "hem" | "aux" — styled like lines (aux only when aux lines show). */
  lineType?: string;
  centerPoint: string;
  radius: string;
  condition?: string;
}

/** A user-definable variable with a label and limits, e.g.
 *  `{ "descriptor": "top length", "value": 44, "minvalue": 0, "maxvalue": 100 }`. */
export interface UserVarDef {
  descriptor?: string;
  value: number;
  minvalue?: number;
  maxvalue?: number;
}

export interface PartDef {
  /** User-editable numeric constants specific to this part (e.g. ease/seam
   *  allowances). Exposed in the "Customize" UI and referenceable from
   *  local_variables and point formulas, just like measurement variables.
   *  Each is a number or a struct with a label and limits (lib/userVars.ts). */
  part_specific_user_definable_variables?: Record<string, number | UserVarDef>;
  /** Optional constants / derived values, evaluated before points.
   *  Values are formula strings that may reference measurement variables,
   *  part_specific_user_definable_variables, or other local variables
   *  (earlier in dependency order). */
  local_variables?: Record<string, string>;
  points: Record<string, PointDef>;
  lines: Record<string, LineDef>;
  /** Optional circles (e.g. a button-hole eye or a button-size marking). */
  circles?: Record<string, CircleDef>;
  /** Display title of the part. */
  name?: string;
  /** Part types this part is (e.g. ["collar"]) and types it can be combined
   *  with (→ "Add collar" above the plot). See lib/matchVariables.ts. */
  part_type?: string | string[];
  can_be_combined_with_types?: string | string[];
  can_be_combined_with_part_types?: string | string[];
  /** Match variables this part needs; it is rendered only if loaded parts
   *  define all of them. */
  used_match_variables?: string | string[];
  /** Pin this part to the part defining this match point (it then moves and
   *  rotates with it). */
  pinned_to_matchpoint?: string;
}

export type Measurements = Record<string, number>;

// ── Line specifications (set per line in pattern edit mode) ──────────────────

/** Type of a line, chosen by the user ("Specify line"). "seam" is the default
 *  for every line. The line type determines the allowance type. */
export type LineType = "seam" | "maxi-allowance-hem" | "mini-allowance-hem" | "fold" | "marker";

/** "marker": the line becomes a marking (drawn dotted, always shown, not part
 *  of the outline, so no seam allowance) — see the lineSpec replay in edits.ts. */
export const LINE_TYPES: LineType[] = ["seam", "maxi-allowance-hem", "mini-allowance-hem", "fold", "marker"];

/** Seam-allowance class of a line (derived from its line type). */
export type AllowanceType = "seam" | "maxi-allowance-hem" | "mini-allowance-hem" | "fold-no-allowance";

/** Seam allowance printed outside each allowance type, in mm. */
export const ALLOWANCE_MM: Record<AllowanceType, number> = {
  seam: 10,
  "maxi-allowance-hem": 40,
  "mini-allowance-hem": 7,
  "fold-no-allowance": 0, // cut directly on the fold line
};

/** The allowance type a line type implies: a fold gets no allowance; the
 *  other line types share their allowance type's name. */
export function allowanceTypeOf(lineType: LineType): AllowanceType {
  return lineType === "fold" || lineType === "marker" ? "fold-no-allowance" : lineType;
}

/** Human-readable allowance width, e.g. "10 mm", "4 cm", "none". */
export function formatAllowance(a: AllowanceType): string {
  const mm = ALLOWANCE_MM[a];
  return mm === 0 ? "none" : mm > 10 ? `${mm / 10} cm` : `${mm} mm`;
}

/** Which lines of different parts belong together when sewing. Informational
 *  only — not used for printing. */
export type MergeMarker =
  | "waistline-front"
  | "waistline-back"
  | "armscye-front"
  | "armscye-back"
  | "neckline-front"
  | "neckline-back";

export const MERGE_MARKERS: MergeMarker[] = [
  "waistline-front",
  "waistline-back",
  "armscye-front",
  "armscye-back",
  "neckline-front",
  "neckline-back",
];

/** Specification of one line of a (possibly derived) part. */
export interface LineSpec {
  lineType: LineType;
  /** Always `allowanceTypeOf(lineType)`. */
  allowance: AllowanceType;
  marker: MergeMarker | null;
}

export const DEFAULT_LINE_SPEC: LineSpec = { lineType: "seam", allowance: "seam", marker: null };
