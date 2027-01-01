// Reference of the "f:…" geometric functions usable in part JSON
// ("x&y": "f:name(args)", evaluated in lib/geometry.ts). Shown in tailor mode
// next to the plot (components/FunctionReference.tsx). Keep in sync with
// geometry.ts when adding or changing a function.

export interface GeoFunctionDoc {
  name: string;
  signature: string;
  /** One line, shown in the list. */
  summary: string;
  /** Short instructions, shown in the tooltip (one entry per paragraph). */
  details: string[];
  /** A JSON snippet (a point entry), copied on click. */
  example: string;
  /** Other accepted names. */
  aliases?: string[];
}

export const GEO_FUNCTION_DOCS: GeoFunctionDoc[] = [
  {
    name: "intersectLines",
    signature: "f:intersectLines(L1, L2)",
    summary: "Crossing point of two lines",
    details: [
      "The first point where the two lines cross (Bézier lines and circle arcs).",
      "If they don't cross, the lines are prolonged straight along the tangent at their closer ends (an arc along its whole circle). Parallel lines give an error.",
      "Use the full line names (L3, not 3).",
    ],
    example: `"P12": { "x&y": "f:intersectLines(L3, L7)" }`,
  },
  {
    name: "lotPointOnLineAtDistance",
    signature: "f:lotPointOnLineAtDistance(L, along, offset)",
    summary: "Point on a perpendicular to a line",
    details: [
      "Goes `along` cm along line L from its start point (arc length), then `offset` cm away at a right angle.",
      "For a line drawn left → right, a positive offset lies below it, a negative one above (y grows downward).",
      "along and offset are formulas (measurements, variables, point(NAME->x)).",
    ],
    example: `"P13": { "x&y": "f:lotPointOnLineAtDistance(L4, BrT1/2, -1.5)" }`,
  },
  {
    name: "prolongLineToReachLength",
    signature: "f:prolongLineToReachLength(L, d, EP|SP)",
    summary: "Extend a line to a total length",
    aliases: ["prolongStraightLineToReachLength"],
    details: [
      "The end point of line L extended (straight, along its end tangent) until L is d cm long in total.",
      "EP (default): extended beyond the end point; SP: beyond the start point. May be a formula, e.g. if(hAbn < 4.5, SP, EP).",
      "d shorter than L gives the point on L at that distance. L itself is not changed.",
      "The line may also be given as a bare number: 8 = L8.",
    ],
    example: `"P14": { "x&y": "f:prolongLineToReachLength(L8, RueL + 2, EP)" }`,
  },
  {
    name: "prolongLineToAddLength",
    signature: "f:prolongLineToAddLength(L, a, EP|SP)",
    summary: "Extend a line by a length",
    aliases: ["prolongLineToAddLenght"],
    details: [
      "Like prolongLineToReachLength, with total length = length of L + a.",
      "a = 0 gives the end point itself; a negative a shortens (the point lies on L).",
      "EP (default) or SP chooses the end that is extended.",
    ],
    example: `"P15": { "x&y": "f:prolongLineToAddLength(L2, 1.5, SP)" }`,
  },
  {
    name: "isMatchPoint",
    signature: "f:isMatchPoint(name)",
    summary: "Point defined in another loaded part",
    details: [
      "Places the point exactly on the match point of that name — a point with \"isMatchPoint\": \"name\" in another loaded part (that part is evaluated first).",
      "Add \"pinned_to_matchpoint\": \"name\" at the top of the part to pin it to that part (it moves with it and shares its seam-allowance outline).",
      "Two parts must not use each other's match points (circular dependency = error).",
    ],
    example: `"1": { "x&y": "f:isMatchPoint(centerFrontNeckPoint)" }`,
  },
];
