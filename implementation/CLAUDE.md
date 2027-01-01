# cutavis — notes for Claude

Sewing patterns defined as formulas. Points are formulas over body measurements;
lines are cubic Béziers between named points. Parts are combined into a pattern
and edited (move / rotate / cut / merge) via a replayable edit history.
Next.js 14 + TypeScript, `expr-eval` for formulas. Run with `npm run dev`.
Type-check with `npx tsc --noEmit`. Don't run `next build` while `next dev` is
running (they share `.next` and it corrupts; restart `npm run dev` to recover).

## Data model

- **Part definition** `patternpartdefinitions/<name>.json` (`lib/types.ts`
  `PartDef`): `part_specific_user_definable_variables`, `local_variables`,
  `points` (`x`/`y` formulas or `"x&y": "f:intersectLines(...)"`), and `lines`.
  Each line has `linePointReferences: [start, c1, c2, end]` (a straight line is
  `[A,A,B,B]`), `lineType` = `seam` | `hem` | `aux` | `marker`, and optional display
  gates `condition` and `conditionForLineToBeDisplayed` (same semantics;
  every one defined must be true, else the line is omitted entirely — no path,
  not in the outline). Formula (optional `if ` prefix, Excel syntax ok,
  point refs ok) or a JSON boolean/number. Missing = displayed. An
  unevaluable one hides the line and reports `line L3 → <key>`
  (`lineConditions` in geometry.ts).
- **Geo functions** (`"x&y": "f:name(args)"`, geometry.ts; arguments are split
  at top-level commas only, so an argument may be a formula with a call; a
  bare number as a line argument means `L<n>` (`resolveLineName`)):
  - `intersectLines(L1, L2)`: the first crossing. If the drawn lines don't
    cross (`intersectProlonged`), each is prolonged straight along the
    tangent at its end CLOSER to the other line (control point → end, next
    control point if coincident, as in prolong). Candidates: ray1 × curve2,
    curve1 × ray2, ray1 × ray2 (forward); the least total extension wins.
    With no forward hit, the two tangent lines are intersected as infinite
    lines (so straight lines behave exactly as before, incl. hits behind an
    end). Parallel tangents → error. Verified: straight (ahead/behind),
    curve end/start tangent → line, ray hitting a curve's middle, parallel.
  - `lotPointOnLineAtDistance(L, along, offset)`: a point on the perpendicular.
  - `prolongLineToReachLength(L, d, e = EP)` (old name
    `prolongStraightLineToReachLength` = alias, same behaviour): the end point
    of line L extended to total length d. With `EP`, the start stays and the
    line is extended beyond the end; with `SP`, the other way round. `e` may be
    quoted or a formula yielding SP/EP (`if(hAbn < 4.5, SP, EP)`; Excel `;`
    works). L itself is unchanged.
    - Length = arc length (`pointAlongBezier`, = chord when straight).
    - The extension is straight along control point → end (C2→EP / C1→SP), so
      it continues the curve's tangent. If that control point coincides with
      the end (straight `[A,A,B,B]`), the next one is used, then the other end.
    - A d shorter than L gives the point ON L at arc length d from the fixed
      end. A negative d is an error.
    - Verified: straight results identical to the old function; a curve gives
      arc + extension = d, collinear with the end tangent.
  - `prolongLineToAddLength(L, a, e = EP)` (the spelling `…AddLenght` is
    accepted too): the same, with total length = length of L + a. a = 0 gives
    the end point itself. A negative a shortens (the point lies on L), and
    shortening by more than L's length is an error. Same code path
    (`PROLONG_FUNCS` / `PROLONG_ADD_FUNCS`).
  - Variables used ONLY inside x&y arguments are not in `collectVariables`, so
    an undefined one is reported as an error ("undefined variable") instead of
    silently becoming 0.
- **Match variables + part types** (`lib/matchVariables.ts`):
  - A line with `"definingMatchVariable": "necklineLengthFront"` defines that
    variable = the arc length of the line as drawn in the part's BASE
    geometry (all keys of its kind, so arcs count whole; a hidden line
    defines nothing; first definer wins).
  - `"used_match_variables": [...]`: the part is evaluated only when the
    loaded parts define ALL of them; they are then in its scope by name (only
    the ones it lists). Otherwise its `base` is null, it is not drawn (not in
    plotPieces / PDF / thumbnail), and `missingMatch` lists what is missing
    (red note above the plot). page `partEval` evaluates in rounds, so a
    consumer may define further match variables. Verified on the shirt: the
    collar appears only with front + back; size 38 → 12.31 / 7.73 cm.
  - `"part_type"` and `"can_be_combined_with_types"` (also accepted:
    `can_be_combined_with_part_types`; string or list). Every type a loaded
    part can be combined with gets an "＋ Add <type>" button above the plot
    (`components/PartTypeShop.tsx`, for everyone), if some part file has that
    type. It opens a horizontally scrollable row of cards (one per part file
    of the type, preview rendered with the current measurements via
    `buildThumbnailSvg`; aux lines if nothing else). A card is addable only
    if its used match variables are defined (else "Needs X (from <part>)");
    loaded ones show "✓ In pattern" + Remove (`handleShopRemove`, confirms
    if edits would be dropped).
  - **Match points**: a point with `"isMatchPoint": "centerFrontNeck"`
    defines a match point (its position in that part's base geometry).
    Another part uses it with `"x&y": "f:isMatchPoint(centerFrontNeck)"`
    (evaluatePart's 3rd argument `matchPoints`; unknown name → point error).
    `"pinned_to_matchpoint": "<name>"` pins the part to the part DEFINING
    that point: `PartPiece.pinnedTo` on the base piece, picked up by
    `applyPatternEdits` as an initial pin (so it moves/rotates with the host
    — and moving it moves the host too, like every pin; `unpin` works).
  - **Joined outline** (`lib/joinedOutline.ts`): a part pinned via
    pinned_to_matchpoint is `joined` (`PartPiece.joined`, set on the base
    piece, kept by `applyPatternEdits` while the pin lasts). Host + joined
    parts form ONE outline for the seam allowance (`allowanceOutlines`,
    used by the plot, the PDF and the thumbnail): their lines combined
    (`combinedGeometry`, keys `<id>::<line>`), seam/hem lines with a free
    end pruned repeatedly (e.g. the placket's L2 lying inside the front),
    outer face traced; one polygon on the HOST id, none on the members. Each
    part alone may be open (the placket lacks the edge along the front; the
    front's centre-front line may be aux/marker). If the combination has no
    closed outline, every member falls back to its own. Cut/rotate still use
    each piece's own outline. Verified: placket left edge −62.5 → allowance
    −63.5; same polygon with front L42 seam or marker.
  - **Hover / click area** (PatternSvg `outlinePaths` → `interactionOutline`):
    if a piece's own outer walk repeats a line (open outline: it runs out and
    back, and the even-odd fill then covered only stray loops — the front's
    diamond dart was the only filled area with L42 aux), its main chain
    (connected component with the longest chord sum) is closed by a straight
    line between its two free ends. Interaction only, never the allowance.
    Verified with L42 seam / aux / marker: front body filled, diamond not;
    the placket gets an area too (before: none).
  - **Order** (`evaluateMatchedParts`, used by page `partEval`): a part is
    evaluated once everything it needs (`matchNeedsOf` = used match
    variables + f:isMatchPoint args + pinned_to_matchpoint) is provided by
    already evaluated parts, in rounds — the file order in the pattern does
    not matter. Leftovers are explained by `explainBlocked`: a CIRCULAR
    dependency (A uses a match name from B and B one from A, also longer
    chains) is an ERROR ("Error: … circular match dependency …", bold red
    box above the plot); otherwise "needs X, which no loaded part defines" /
    "X (from Y) could not be evaluated". Shop cards also need the match
    points (`PartInfo.usedMatchPoints` / `definedMatchPoints`).
  - Verified with the real front + button_placket: placket point 1 = front
    point 23; moving the front by (10,5) moves the placket with it; a
    constructed cycle reports the error on both parts.
  - `/api/part-info`: `{file: {title?, partTypes, combinableTypes,
    usedMatchVariables, definedMatchVariables, error?}}`, re-read when
    `partFiles` changes and when a shop opens.
  - **After saving parts** (`saveAll`): the saved parts' metadata is set at
    once from their text (`partInfoOf`), then re-read from disk; the shop
    re-fetches its preview texts. A changed part_type / combinable list
    (`partTypeChange` saved vs. new text) is reported in the save message,
    e.g. "front: part type +top; combinable with +skirt". Buttons use the
    LIVE JSON for combinable types but the SAVED files for which parts have a
    type, so a new part_type is offered only once it is saved.
- **User variables** (`part_specific_user_definable_variables`,
  `lib/userVars.ts`): each entry is a number OR a struct
  `{ "descriptor", "value", "minvalue"?, "maxvalue"? }` (keys
  case-insensitive; description/min/max accepted). E.g.
  basicTopWithDarts_Front_Passformklasse4.json uses structs, the Back file
  plain numbers.
  - Formulas use the variable NAME; the scope value (`userVarValues`, used
    by page `partEntries` and `evaluateDefinedPart`) is clamped to
    [min, max]. Unusable entries / out-of-range values are reported as
    `user variable <name>` errors (`userVarErrors`).
  - "Customize pattern" shows the descriptor (variable name as tooltip in
    tailor mode), a red input when out of range; the input has min/max and is
    clamped back on blur. A name defined by several parts: value/descriptor
    from the first, limits = the narrowest combined range.
  - **Customize changes are TEMPORARY** (`customOverrides` name → value, page
    state only): applied on top of the defaults in `partEntries` via
    `customOverridesFor` (only names the part defines, clamped to THAT
    part's limits). They never touch the part JSON (so nothing becomes
    unsaved and "Save & done" can't write them), aren't persisted, and are
    cleared by `handleLoadPattern` and `openPattern` (after its confirm) —
    returning to the start page and reopening, or a browser reload, shows the
    definition's values. A changed input is green (tooltip = the pattern's
    value); "↺ Reset to pattern values" clears all. The PDF and the
    thumbnail use what is on screen, i.e. include current overrides.
  - `setUserVariableInText` (partText.ts) patches a plain number OR a
    struct's "value" in place (bracket/string-aware scan; verified by
    re-parsing). No longer used by Customize; kept for programmatic edits.
- **Part JSON text is kept verbatim** (load, editor, save API, Customize
  pattern): never `JSON.parse` → `JSON.stringify` it, since JS puts
  integer-like keys ("1", "10") first and reorders points like "3b".
  `lib/partText.ts`: `checkedPartText` (validate only) and
  `setUserVariableInText` (patches one user-variable number in place,
  verified by re-parsing; null → caller falls back to stringify).
- **Circle-arc lines** (`"circleDefinition": {centerPoint, radiusDefPoint,
  circleDirection, lengthAlongCircle}` INSTEAD of linePointReferences; e.g.
  L2 in basicTopWithDarts_Back_Passformklasse4.json):
  - Radius = |centre → radiusDefPoint|; the arc starts at radiusDefPoint and
    runs `lengthAlongCircle` cm of arc (formula, Excel ok). Direction
    right/clockwise/cw = clockwise ON SCREEN (y down), left/counterclockwise/
    anticlockwise/ccw the other way. Negative length = other way; longer than
    the circle → full circle + "(note)".
  - Keys case-insensitive; typos `lenghtAlongCircle` / `cicleDirection`
    accepted (`parseCircleArcDef`).
  - Drawn as cubic segments of ≤ 30° (`arcBeziers`, radial error < 4e-7·r;
    90° segments were 0.1 mm off at r=35, visible in intersections), keyed
    `L2`, `L2#2`, … like fragments, so every consumer still sees one cubic
    per path key. `resolveArc` is shared by drawing and intersectLines.
  - **intersectLines** works on arcs (`LineShape {segs, circle?}`,
    `crossLineShapes`): first crossing of the drawn segments. If none
    (`intersectProlongedShapes`): an arc is prolonged along its WHOLE circle,
    a Bézier line along its closer-end tangent (closer to the arc/circle);
    the crossing nearest to both drawn lines (sum of distances) wins. Two
    Bézier lines keep the old `intersectProlonged`. Verified exact vs. hand
    results (line×arc, too-short arc, both short, arc×arc, swapped args,
    miss → error).
  - Conditions work as for other lines. lot / prolong on an arc line give an
    error ("does not support the circle arc … yet").
- **Malformed lines never crash**: `sanitizeLines` (geometry.ts, run before
  `normalizeFormulas` in evaluatePart/collectVariables) drops lines that
  aren't objects with exactly 4 `linePointReferences` (numbers → names) or
  whose display condition has a wrong type, reporting `line L5`. page.tsx
  `partEntries` also wraps evaluation in try/catch (error key `definition`).
- **Evaluation** `evaluatePart(part, measurements)` in `lib/geometry.ts` →
  `GeometryResult { points, paths (SVG "M x y C …" keyed by line name),
  lineTypes, localValues, bbox, errors }`. After this, there are no formulas.
  - Error keys name what failed: `point P5`, `point P5 → x`, `line L3`,
    `line L3 → condition`, `circle c1`, `local variable w`, `points (cycle)`;
    messages quote the failing formula / definition. `mergeGeometries`
    always prefixes them with the part id (`frontPart › point P5`).
- **Pattern** `patterndefinitions/<name>.json` = `{ version:1, name?, parts:[fileIds],
  edits:[PatternEdit…] }`. API: `/api/patterns`, `/api/patterns/[name]`,
  `/api/pattern-titles` (`{file: name}`), `/api/parts`, `/api/parts/[name]`.
  - `PUT /api/patterns/[name]?create=1` refuses (409) to overwrite an existing
    file (written with flag `wx`); used by Copy / New pattern.
  - **Copy pattern** (edit mode, "⧉ Copy pattern" in Define pattern;
    `handleCopyPattern`): `NewPatternModal` asks for the display name; the
    file name is derived (`fileNameFor`: umlauts → ae/oe/ue/ss, other
    characters → `_`, `_2`, `_3`… if taken) and editable. Saves the CURRENT
    parts + edits (unsaved edits included) with that title, copies the
    original's pictures, and continues editing the copy (currentPatternName,
    savedPatternSig, URL hash via `showPatternInUrl`). The original keeps its
    last saved state; part files are shared, so unsaved part JSON stays
    unsaved.
  - **New pattern** (start page, tailor mode only: a dashed "+ New pattern"
    card, `PatternShop onNewPattern`; `handleCreatePattern`): the same modal
    with part checkboxes (`partFiles`, none required). Confirms if the
    current pattern has unsaved changes, creates the file (no edits), loads
    it and enters edit mode — via the `editAfterCreate` effect, because
    calling `enterPatternEdit` after the awaits would persist the OLD
    pattern's state from the stale closure.
  - **New part** ("+ Add part" in Define pattern → `AddPartModal` tab "New
    part"; `handleCreatePart`): name = file name (`[\w-]+`, must not
    exist), "From scratch" (`EMPTY_PART_TEXT`: the four sections, empty) or
    "From a copy of" a part file (its raw text, byte-identical). Created at
    once via `PUT /api/parts/<name>?create=1` (409 if it exists, flag `wx`),
    added to the pattern, then opened in edit-part mode on the JSON tab via
    the `editNewPart` effect → `requestPartEdit(name, undefined, "json")`
    (so the save prompt for the previously edited part still applies;
    `startPartEdit`/`requestPartEdit` take the tab, kept in `switchTabRef`
    across the prompt). Tab "Existing part" = the old add-a-file behaviour.
  - **`name` = display title** (hand-edited in the JSON; no editor UI). Used on
    the start-page cards, the canvas header and the PDF (document title,
    overview heading, tile footers, download file name). Fallback = file name.
    Page: `patternTitles` state + `titleOf(file)`; refreshed on mount, on
    load and when returning to the start page.
  - Saving goes through `buildPattern(parts, edits, title)`, which PRESERVES
    `name` (key order version, name, parts, edits). Saving under a new file
    name carries the title over. `patternSignature` ignores it (no dirty flag).
- **Variables**: measurement sets (`lib/measurementSets.ts`) + body-form values
  (`lib/bodyformVariables.ts`) + calculated variables + each part's own user
  variables. Page scope for a part =
  `{...measurements, ...bodyformValues, ...calculated, ...part_specific}`.
- **Measurement CSV / size types** (`../measurement_variables.csv`,
  `parseMeasurementCsv` in `lib/variableCsv.ts`):
  - One header row per size type (`International sizes:;M;L`,
    `European sizes:;38 (EU);40 (EU)`; a header = first cell ending in `:`, or
    the older `measurement_variable` row), then the data rows.
  - Optional leading DESCRIPTION column (`;International sizes:;M;L`,
    `description:;European sizes:;…`, `Waist;TaU;72;76`): detected when the
    first header-like row has its size type in the 2nd cell
    (`descriptionOffset`); the column is split off before the normal
    parsing, its header cells are ignored. Returned as
    `measurementDescriptions {var → text}` (via `/api/variables`) and shown
    as the headline of each measurement input (description bold, the
    variable name small and grey beside it; just the name if none). Files
    without the column still parse as before.
  - Set KEY = the label in the LAST header row (so "38 (EU)" stays the key,
    as with the old single header). `sizeSystems: {name, labels{key→label}}[]`
    is returned by `/api/variables`.
  - Page: on mount the tables come from the CSV (`applyMeasurementTables`;
    the bundled `lib/measurementSets.ts` is only a fallback). Stored values are
    kept, and missing variables are filled from the selected set.
  - The "Size type" dropdown (shown if > 1 type, for everyone, persisted
    `sizeSystem`) only RELABELS the sizes (`sizeLabel(key)`) in the set
    dropdowns, the section hint and the PDF.
  - "↺ Reset all" next to the standard-size dropdown
    (`handleResetAllMeasurements`, confirms first) = `handleSetChange(selectedSet)`:
    every measurement, hidden ones included, and every per-measurement size
    back to the selected size. Disabled unless `anyMeasurementDiffers`.
  - **Measurement dropdown + figures**: the listed measurements are ONE
    dropdown (`.measurement-select`, entries = descriptions, " ●" marks a
    custom value); below it only the chosen measurement's input (cm), size
    dropdown and "↺ Reset" (`.measurement-picker`). Choice =
    `selectedMeasurement` (default "BrU"; `activeMeasurement` falls back to
    BrU / the first listed one if it isn't listed). While Measurements is
    open, `.figurine-panel` (first child of `.plot-panel`, left of the plot;
    below it on phones) shows the description,
    `assets/figurine_<var>.svg` via `/api/figurines/[name]` (an `<img>`, so
    SVG scripts never run; 404 → "No figure … yet", remembered in
    `missingFigures`) and the current value.
  - **Only used measurements are listed** (`shownMeasurementNames`, always,
    tailor mode or not; `lib/usedVariables.ts` `usedMeasurements`): names in
    any formula string of the loaded parts (local_variables, points incl.
    `x&y` geo-function arguments, lines, circles; not the point/line-name
    fields) and of `definePart` edits, expanded transitively through the
    calculated variables (e.g. basicTop gets HaU only via HlB). Names a part
    defines itself (locals, user variables) shadow measurements. If a part's
    JSON doesn't parse, all are listed. A note says how many are hidden. The
    set dropdowns still set ALL measurements; `anyMeasurementCustom` counts
    only the listed ones. Body-form and calculated variables are not filtered.
  - Custom values (`isCustomMeasurement`: value ≠ the value of the set
    chosen in its row): the input is light green (`measurement-custom`), the
    row's set dropdown light pink, and a "↺ Reset" button appears
    (`handleMeasurementReset` → back to the row's set value). If any is
    custom, the main set dropdown is light pink too (`.customized`).
  - Tailor mode: "↻ Re-import measurements from CSV" at the end of the
    measurement list (`handleReimportMeasurements`) resets every measurement
    to the CSV value of the size chosen in its row (custom values are
    replaced). The older "Reload from CSV files" (all CSVs) stays at the end of
    the section.
- **Calculated variables** (`../calculated_variables.csv`,
  `lib/calculatedVariables.ts`):
  - CSV: header `calculated_variable;formula`, one row per variable. The
    formulas are Excel style and QUOTED, since Excel's argument separator `;` is
    also the file's column separator, so the reader is quote-aware
    (`parseCalculatedCsv`; the other CSV parsers split naively).
  - `excelToExpr` translates to expr-eval: leading `=` dropped, `IF(c;a;b)` →
    `if(c,a,b)` (any case, nesting is fine), `;` → `,`, `<>` → `!=`, `=` →
    `==`, `AND/OR/NOT(...)` → operators. Decimals must use `.`.
  - `evaluateCalculated(defs, {measurements + body-form})` resolves
    dependencies (a variable may use another one, in any file order) and
    returns `{values, errors}`. Errors (unknown variable, cycle, invalid
    formula, name clash with a measurement — the measurement wins) leave only
    that variable out; the others still work.
  - The API `/api/variables` returns `calculatedVariables` (file optional); the
    page loads them on mount and on "Reload from CSV files", derives `calculated`
    in a memo, and merges the values into `variableValues`, which feeds parts,
    defined parts, conditions etc. It re-evaluates on every measurement /
    body-form change. Shown read-only under "Calculated variables" in the
    Measurements section (tooltip = formula, errors in red).
  - Uses the same built-in-name stripping as part formulas (`length` etc.).
  - Simple arithmetic (`isSimpleArithmetic`: only names, numbers,
    `+ - * / ( )`, no function call), quoted or not, with or without a leading
    `=`, is taken as it is. Decimal commas are allowed there (`BrU*0,5`), since
    such a formula has no argument lists. It is evaluated by expr-eval, never
    by JS `eval()`. Outside simple arithmetic, decimals must use `.`.
  - In part JSON just use the name (`"y": "AlT + AlT_Zg"`). Don't redefine a
    calculated variable as a local variable: the local shadows the CSV value.
  - Part formulas (locals, point x/y, radii, conditions) also accept the
    Excel syntax (`normalizeFormulas` in geometry.ts → `excelToExpr`), but
    only formulas with `;`, `<>` or a leading `=`. Before this, `;` (the
    expr-eval sequence operator) silently gave NaN.
  - Verified on the real CSV: 38 → AlT 19.8 / ArD 9.5 / BrB 18; 40 → 20.2 /
    10.5 / 18.5, and all branches of the nested formulas.

## Edit model (`lib/edits.ts`, the single extension point)

`PatternEdit` = `translate{part,dx,dy}` | `rotate{part,center:SplitAnchor,angle(rad)}`
| `split{part,from:SplitAnchor,to:SplitAnchor,bow?:CutBow}` |
`merge{partA,lineA,partB,lineB}` | `lineSpec{part,line,allowance,marker}` |
`smooth{part,lines[]}` | `deleteLine{part,line}` |
`drawLine{part,name,from,to,bow?,lineType}` |
`movePoint{part,at:{line,end},dx,dy,mode,ref}`.

- **Smooth** (`lib/smooth.ts`):
  - `findSmoothRun` orders the picked lines along the outer outline and
    requires ONE consecutive run (it may wrap around the loop start), at least
    2 lines and not the whole loop.
  - Gaps made only of short lines (each ≤ `SMOOTH_SKIP_MAX_CM` = 1 cm, e.g.
    merge bridges) between picked lines are filled automatically. Short lines
    beyond the run ends are not added. If every gap is short, the longest one
    stays open so the loop never closes.
  - The committed edit stores the FULL run (incl. auto-filled lines), so the
    replay doesn't depend on the 1 cm rule. The overlay highlights the
    auto-included lines, and the toolbar text counts them.
  - **Replay matches by line kind + order, not exact names**
    (`resolveStoredRun`, used by `smoothGeometry`):
    - Why: generated names (`merge`, `merge#2`, `cut#3`, and fragment
      duplicates `L12#2`) are assigned in outline-walk order and get RESHUFFLED
      when geometry changes. Seen in saddleSkirt.json: the stored `merge` later
      named a bridge on the other edge, and the smoothing was silently skipped.
    - How: kind = name without `#n` / `~…`. The stored sequence is searched
      as a consecutive run in either direction, and the candidate with the
      most exact names wins. A stored `merge` may be missing (bridge vanished
      because its gap closed). Lengths are ignored.
    - The interactive picker (`findSmoothRun`, with the 1 cm gap filling) is
      unchanged.
  - Same fragility elsewhere: other edits that reference generated line names
    (merge lineA/lineB, lineSpec, cut/rotate anchors on derived pieces) can
    still hit the wrong line after a resize.
  - `fitCubicToChain` keeps the run's end points and fits P1/P2 by **weighted**
    least squares. Samples are evenly spaced along the chain, and each sample
    is weighted by the length of its line, so a line's influence ∝ length².
    Long lines are followed closely; short jags (e.g. merge bridges) are
    absorbed.
  - The fit alternates solve and Newton reparameterization, up to 150 passes
    with early exit. Fewer passes left ≈ 0.7 mm error on an exact cubic; now
    it is ≈ 0.0003 mm in < 10 ms.
  - `smoothGeometry` replaces the run in place: it keeps all other lines (incl.
    aux) and points, drops points on the run's inner joints, and adds a seam
    line `smooth` (`smooth#2`, …) that inherits the line spec of the longest
    replaced line. It is re-fitted on every replay; if the lines are no longer
    a valid run, the edit is skipped.
  - UI "〰 Smooth" (`smooth` state): reuses the merge overlay's segment picker
    (`smoothOverlaySegs`). Clicking toggles lines; a line of another piece
    starts a new selection. An orange live preview of the fitted curve is
    shown; "Smooth now" commits.
  - The fit does not force tangent continuity with the neighbouring lines
    (corners at the run ends stay).
- **Piece names** (`rename{part,name}` edit):
  - `applyPatternEdits` keeps a `names` map and returns `PartPiece.name`; use
    `pieceLabel(p)` for "name or id". An empty or blank name removes the name.
  - Cut children inherit `"<name> (n)"`. A merge gets `"<A> + <B>"` (ids for
    unnamed sides) when either side is named.
  - Shown as a label at `labelCenter(g)` (lib/labelCenter.ts: centre of the
    bounds of the NON-aux lines and circles, sampled; whole bbox only if there
    are none) — same spot on the plot, the PDF tiles and the PDF overview map: on the plot (bold name, or the
    id in muted grey) and in the PDF (14 pt name with the 6.5 pt id under it,
    or a 10 pt id). The PDF overview lists them on the map and in "Parts:".
    The Pattern-tab lists show "id — name".
  - UI: "🏷 Name" in the edit toolbar for the selected piece opens an inline
    field (`naming` state, part of `toolBusy`); Enter saves, Esc cancels.
  - PDF text uses Latin-1/WinAnsi: umlauts and ß are fine; characters outside
    Latin-1 print as "?".
- **Define part → new part** (`definePart{part,def,measures,at,name?}` edit;
  `lib/definePart.ts`, overlay `components/DefineLayer.tsx`):
  - Measure sub-mode: measure along the outline of ANY piece. The start snaps
    to any outline; the end follows that piece's outline. The distance is shown
    at the cursor; you can type a value + Enter; Esc cancels. Each
    measurement is named `d_1`, `d_2`, … (purple diamond + label).
    - **Absolute**: `{kind:"absolute", value}`.
    - **Relative**: `{kind:"relative", part, from, to: SplitAnchor, long?, value}`
      with t along the lines' definition direction. `measureRelative`
      re-measures the arc length between the anchors (shorter way, or longer
      if `long`), so it works even if the outline walk flips direction.
      `value` is the fallback if the piece or its lines are gone.
  - Formula sub-mode: a JSON textarea (part-file format). The default is
    `rectangleTemplate` with `local_variables {width: d_1 | "10", height: d_2 |
    "3"}`. Formulas may use d_n AND pattern variables (body measurements).
  - The live preview uses `evaluateDefinedPart`, the same function as the
    replay. "Save part" creates `defined_<n>` (first free id), placed to the
    right of everything (`placementRightOf`) with its top-left at `at`; an
    optional name goes to the names map.
  - Replay: `applyPatternEdits(bases, edits, vars)`. The page passes
    `variableValues` (re-runs on measurement changes); relative d_n are
    re-measured on the pieces as they are at that point of the history.
    Scope = vars < part_specific vars < d values; unknown names → 0.
  - Defined parts aren't loaded files (`rootPartOf(id, loadedFiles)` → null),
    but they ARE edit targets: page `definedParts` (ids of definePart edits)
    + `loadedFiles` = `editUnits`, listed in "Define pattern" (tag
    "defined"), editable in edit-part mode (`activeDefinedEdit`; tools work
    on their pieces). Their JSON tab edits the edit's `def`
    (`setDefinedPartText`: valid JSON object → replaces `def`, saved with
    the pattern; the typed text lives in `definedTexts` and is shown only
    while it still matches the stored def, so undo shows the restored one).
    ✕ removes the definePart edit and every edit touching its pieces.
    **Its measurements**: while a defined part is edited, a "Measurement"
    dropdown (edit-highlight block, `definedMeasures`, `hlMeasure`) lists its
    d_n with the value the part uses (re-measured on the pieces as they were
    at the definePart edit: `applyPatternEdits(basePieces, edits.slice(0, i))`)
    — "fixed value" for absolute ones, "along <piece>" for relative ones. The
    chosen relative one's outline stretch (`measureSection` in
    definePart.ts, same rules as `measureRelative`) is drawn in purple with
    diamonds and a "d_1 = 20.6 cm" label (PatternSvg `measureHighlight`), on
    the CURRENT piece if it still exists, else on the piece as it was then
    (noted below the dropdown).
    `unitOfPiece`: a loaded file wins over a defined part (merged pieces).
- **Relative moves** (`translate{…, rel?: RelativeMove}`, `lib/relativeMove.ts`):
  - A move stores, besides the absolute `dx/dy`, an anchor pair: the moved
    part's `lineA` at `tA` = 0.5 (middle) and the other part's `lineB` at
    `tB` (nearest point), with t along each line's definition direction, plus
    the `gap` vector B→A at the end of the move.
  - Replay (`resolveRelativeMove`) shifts the part so A lands at B + gap. Lines
    moved next to each other therefore stay together, centred, after resizes.
  - If the other part or a line is gone, it falls back to `dx/dy`. Old
    translate edits without `rel` stay absolute.
  - Drag (`relativeMoveAfterDrag`): picks the outline-line pair (moved part ×
    any other part) with the smallest mean distance after the move.
  - "Pull together" (merge mode, `relativeMoveForLines`): anchors exactly the
    two lines being aligned.
  - Verified: front/back hems pulled together at size 38 stay 0.000 cm apart
    at size 40 (an absolute move drifts 0.75 cm).
- **Circles** (part JSON `circles: { name: { lineType, centerPoint, radius,
  condition? } }`, e.g. `patternpartdefinitions/buttonhole.json`):
  - `radius` is a formula (variables, point refs); `condition` works as for
    lines. Evaluated into `GeometryResult.circles {cx, cy, r, lineType}`, and
    the bbox includes them (`boundsWithCircles`).
  - They are MARKINGS: not in `paths`, so no outline and no seam allowance
    (a button hole part has no closed outline).
  - They are carried by translate/rotate/definePart placement/smooth. A cut
    keeps a circle with the piece containing its centre (`pieceToGeometry`); a
    merge unions them.
  - Drawn in PatternSvg (aux only with "show aux lines"; a wide transparent
    stroke makes them clickable) and in the PDF as four cubic arcs
    (`circleCurves`).
- **Pins** (`pin{part, host, anchor, offset}` / `unpin{part}`, `lib/pin.ts`):
  - The pinned part's reference point (bbox centre) is stored relative to the
    nearest point on the host's outline (`anchor` = line + definition-direction
    t, plus `offset`). On replay it is re-placed there, so it follows the host
    on resizes (verified: size 38 → 40 keeps the offset exactly).
  - Replay keeps a `pins` map. translate/rotate apply to the whole
    combination (`groupOf` = everything with the same root host).
  - A cut host passes its own pin to all pieces, and its pinned parts are
    re-pinned to the piece containing their reference point. A merge passes
    pins to the merged id. Deleting a host releases its parts. Cycles are
    refused.
  - `PartPiece.pinnedTo`; page `pinGroups` → PatternSvg `groups`, so the
    drag/rotate preview moves the whole combination.
  - UI: "📌 Pin to part" (`pinPick` state, in `toolBusy`): select the part,
    click the tool, click the host (`pickOnly`: clicks pick, no drag). For a
    pinned part the tool is "Unpin part".
  - Relative moves exclude the part's own combination when choosing the
    anchor neighbour.
  - Rotate needs a closed outline, so rotate a combination via its host.
- **Delete** (`delete{part}` edit): removes any piece (loaded, cut, merged,
  defined) and its name; later edits on it are skipped; undo restores it.
  UI: "🗑 Delete part" (edit toolbar, selected piece) or the Del/Backspace key
  (ignored while typing in a field or while a tool is active). This differs
  from the ✕ next to the part dropdown (`handleRemovePart`), which unloads a
  whole part FILE plus all its edits and is not undoable.
- **Delete line** (`deleteLine{part,line}` edit, `lib/deleteLine.ts`):
  - Removes one line of a piece (any type: seam, hem, aux, cut, merge…):
    its path, lineType and lineSpec. Points stay.
  - `line` is the picked path key. Keys of the SAME line kind (`#n`/`~…`
    stripped) connected to it end to end go with it (`lineDeleteGroup`), so
    a circle arc (`L2`, `L2#2`, …) is deleted whole, while an unconnected
    fragment of the same source line (`L12` / `L12#2` across a dart) stays.
  - Skipped if the piece or line is missing. Deleting an outline line opens
    the outline: the piece then has no seam allowance and can't be cut or
    rotated (undo restores it).
  - UI "⌫ Delete line" (`lineDelete` state, in `toolBusy`): reuses the
    merge overlay's segment picker (`lineDeleteOverlaySegs`: every drawn
    line of every piece, aux lines only while shown). Picking highlights the
    line + its group; "⌫ Delete line" commits and stays in the mode; "Done"
    leaves it.
- **Draw line** (`drawLine` edit, `lib/drawLine.ts`, overlay
  `components/DrawLineLayer.tsx`):
  - Both ends are `SplitAnchor`s on lines of ONE piece (t along the line's
    definition direction), so the line follows resizes. Shape = cubic Bézier
    with a chord-relative `CutBow` (as curved cuts; none = straight
    `[A,A,B,B]`). Name `D1`, `D2`… (stored; the next free one if taken —
    not `#n`, which would make lineKind group them). lineType
    seam / hem / aux. Skipped if an anchor line is missing or both ends
    coincide.
  - UI "✏ Draw line" (`drawLine` state, in `toolBusy`): click start, then
    end (end restricted to the start's piece). "Snap to line ends" (default
    on, `drawSnap`): `snapToLineEnd` (t = 0 / 1, radius 6·unit); off:
    `snapToLinePoint` (any t, radius 4·unit, sampled + golden-section
    refined). Aux lines are targets only while shown. Then the ends (re-
    snapped, kept on the other end's piece) and two hollow control points
    are draggable (window listeners); Straighten / Start over / "✏ Draw
    line now" (commits, stays in the tool) / Done.
- **Move point** (`movePoint` edit, `lib/movePoint.ts`, overlay
  `components/MovePointLayer.tsx`):
  - Movable = start/end points of VISIBLE (non-aux) lines; the point is
    stored as `at {line, end 0|1}`. Moving moves the end of EVERY line
    ending there (aux too) plus that end's neighbouring control point (curves
    keep their shape, straight lines stay straight), and named points on it.
  - `ref` = width/height of the attached visible lines at commit time. Replay:
    ratioX/Y = MAX over ref lines of current/stored width/height (extent
    < 1e-3 cm ignored; none → 1). mode `relative` ("fully relative",
    default) scales dx and dy, `relativeX` only dx, `relativeY` only dy,
    `absolute` neither. Verified with the 130 % / 105 % example (→ 130 %).
  - UI "✥ Move point" (`movePointActive`, in `toolBusy`; mode dropdown,
    `movePointMode`): handles on the movable points of the EDITED part's
    pieces; dragging shows the changed lines dashed orange + Δx/Δy, release
    commits (a click without moving does nothing). Part dragging is off
    while the tool is active.
- **Edit history** (tailor mode, left-panel section "Edit history", hint =
  count + how many have no effect; `lib/editLabels.ts` `describeEdit` /
  `editParts`):
  - One row per edit (number, icon, description with piece names), in replay
    order. `applyPatternEdits(bases, edits, vars, applied)` fills
    `applied[i] = false` for every edit it skips (missing piece/line,
    degenerate cut, failed smooth/move/draw/delete-line, delete of a missing
    piece, unpin without pin); page `editApplied` (from the `plotEval` memo).
    Such rows are dimmed with "— no effect".
  - ✕ deletes ONE edit anywhere (`handleDeleteEdit`, cancels an active
    tool); later edits stay and may then have no effect. "↶ Restore" re-inserts
    the last deleted one at its index, only while the history is unchanged
    since (`removedEdit.after === edits`). Works in and out of edit mode
    (saving needs edit mode → Save & done).
  - Hovering a row highlights its (first) piece on the plot
    (`historyHoverPart` → PatternSvg `highlightedPart`).
  - Verified on saddleSkirt.json (size 38): the one-dart edits 10–12, 15, 21
    report no effect; without the cut (#2), 21 edits have no effect.
- page.tsx: one `toolBusy` flag (cut/rotate/merge/specify/lineDelete/drawLine/movePoint/smooth/naming/define) gates all
  `can*` flags and toolbar visibility. Add new tools to it.

- **Marker lines** (lineType `marker`, in the part JSON, via "Specify line"
  → line type "marker", or "Draw line" → marker):
  - Markings: ALWAYS shown (unlike aux), drawn DOTTED (0-length dashes,
    round caps) on the plot, the overlays, the thumbnail and the PDF tiles
    (`0.9 w [0 2.4]`; circles with lineType marker too). Not part of the
    outline (`boundarySegments` takes only seam/hem), so no seam allowance;
    dropped by a cut like aux lines.
  - A `lineSpec` edit with lineType "marker" also sets the piece's
    `lineTypes[line] = "marker"` and keeps the old type in
    `lineTypesBeforeMarker`; a later spec with another type restores it (a
    JSON marker line becomes "seam"). Making an OUTLINE line a marker opens
    the outline (no allowance, no cut/rotate) — undo / Edit history restores.
  - "Specify line" can therefore also pick lines off the outline: markers
    always, aux lines while shown (aux → marker). A JSON marker line is
    prefilled as "marker". Allowance type of "marker" = fold-no-allowance (0).
  - Verified: seam→marker opens the outline, →seam restores (allowance back);
    aux→marker→fold gives aux again; thumbnail dotted.
- **Line specs** (`lib/types.ts`):
  - `LineSpec {lineType, allowance, marker}`. The user picks the **line type**
    (`seam` | `maxi-allowance-hem` | `mini-allowance-hem` | `fold` | `marker`). The
    **allowance type** is always derived from it with `allowanceTypeOf`:
    fold → `fold-no-allowance`; the others share their name.
  - `ALLOWANCE_MM`: seam 10, maxi 40, mini 7, fold-no-allowance 0 mm. A fold
    edge's allowance outline lies exactly on the fold line.
  - New `lineSpec` edits store `lineType` (+ the derived `allowance`). Older
    edits have only `allowance`, which `lineSpecFromEdit` reads as the line
    type of the same name. The allowance is re-derived on replay, so a fold can
    never carry an allowance.
  - Markers are waistline-, armscye- and neckline-front/back. They are
    informational and NOT printed.
  - Stored on `GeometryResult.lineSpecs[lineName]`; a missing entry means
    `DEFAULT_LINE_SPEC` (seam, no marker).
  - Set by `lineSpec` edits in the history (undoable; a later edit on the same
    line wins). The edits work on pieces, so cut edges and merge seams of
    derived parts can be specified too.
  - `pieceToGeometry` copies a fragment's spec from its source line, so a spec
    set before a cut survives it; new `cut` edges get the default.
    `mergeGeometryPair` unions both parts' specs.
  - These are separate from the part JSON's `lineType` (`seam`/`hem`/`aux`,
    which controls visibility).

- Edits are **stored as data and replayed in geometry space on every render**
  (`applyPatternEdits(bases, edits)`): one ordered pass over ALL edits against a
  shared map from piece id to geometry. Measurement changes therefore reshape
  pieces instead of invalidating them. Undo = drop the last edit.
- An edit whose target piece or line is missing, or whose cut is degenerate, is
  **silently skipped**. `parsePathBezier(undefined)` returns null for exactly
  this case. Before that guard, a rotate about a line the piece lacked threw
  and crashed the render.
- `SplitAnchor {line, t}`: `t` is measured along the line's **definition
  direction** (`parsePathBezier(g.paths[line])`), NOT the outline-walk direction.
  The walk can flip an edge between measurements, so walk-relative t used to
  jump. The UI converts with `nearestParamOnBezier` before storing.
- `CutBow {c1:[along,perp], c2:[along,perp]}` is chord-relative, so it scales
  with the chord.
- Piece ids: split children are named `<parent>_<n>` (n = 1, 2, … ordered by
  centroid, left→right then top→bottom), e.g. `partA_2_1`. A merge produces
  `idA&idB`. Use `belongsToPart(pieceId, partId)` (only numeric `_n` suffixes
  count as derived) and `rootPartOf(id, loadedFiles)` to map a piece back to
  its loaded part file. Part file names may contain `_` themselves, so never
  just split on `_`. If a child id is already taken (e.g. a loaded file named
  `partA_1`), that split is skipped instead of overwriting the other piece.
  Legacy ids (`part#A#B`) are converted by `migrateEdits` when a pattern or
  stored state is loaded.
- Derived parts are NOT JSON files. They are always recomputed from the base
  part plus the history, so they follow measurement changes. The Pattern tab
  lists them under their part (overview: click to highlight; edit mode: click
  to select for move/rotate/cut/merge).

## How a cut defines the resulting polygons (`lib/split.ts`, `splitGeometry`)

1. **Outline**: `boundarySegments` takes only the seam/hem paths →
   `extractOuterBoundary` builds a planar graph (clusters vertices, sorts
   half-edges by angle) and traces the **outer face**. Result: one ordered loop
   that dips into dart notches. Darts are extra seam lines (vertices of degree 3),
   and the outline topology depends on measurements (e.g. back/skirt side seams
   are gated by `condition: "abs(hAbn) < 4.5"`), so the outline is never stitched
   naively.
2. **Anchors** → a point on the line's definition Bézier → re-projected onto that
   line's edge in the loop.
3. **`arrangeCut`** (planar arrangement):
   - Intersect the cut with every loop edge, dart legs included.
   - Keep the cut sub-spans whose midpoint lies inside the material; spans across
     a dart notch are dropped.
   - Split each crossed edge at its crossings. Force both sides to the same
     canonical crossing coordinate; otherwise the graph disconnects and 0 faces
     survive.
   - `buildArrangementFaces` traces all faces; drop the largest |area| face (the
     outside). Every other face above `minArea` is a piece, so a cut through
     darts gives ≥3 pieces.
   - Don't filter faces by centroid-in-polygon: a concave piece's centroid can
     lie in a notch.
4. Pieces are sorted by centroid and named (see piece ids above).
5. **`pieceToGeometry`**: each piece becomes a flat, self-contained
   `GeometryResult`:
   - `paths` holds ONLY the piece's face edges, in face-walk order. Each edge is
     oriented along the walk, not necessarily the original definition direction.
   - Fragments keep the ORIGINAL line name (`L12` can be a different fragment in
     two sibling pieces). Duplicate keys within one piece get `#2`, `#3`.
   - Each inside cut span is its own edge: a piece spanning darts gets `cut`,
     `cut#2`, `cut#3`, numbered in walk order, so these names are fragile as
     anchors. All cut edges are typed `"seam"`.
   - Dropped: aux lines, interior points, formulas, conditions,
     `mergeLineAliasInOtherPartalPattern`. Point labels survive only where a
     source point coincides with a corner; cut corners are unlabeled.
   - Interior dart spurs that are not on the outer outline for the current
     measurements are NOT cut.

Example: the back part of `low_waist_skirt` (sizes 38/40 EU) cut L12→L17 gives 4
pieces:
`_1[L12,L30,L27,cut]`,
`_2[L12,cut,L27,L28,cut#2,L25,L24,cut#3,L17,L18,L19]`,
`_3[L25,cut,L28,L29]`, `_4[L17,cut,L24,L26]`.

## Seam allowance (`lib/allowance.ts`, `seamAllowanceOutline(g)`)

The allowance is a closed polygon (cm) outside the piece's outer outline:
1. Each loop segment gets the allowance of its own line (`allowanceCm`).
2. **Darts are bridged first** (`bridgeDarts`). A concave vertex whose legs
   are < 40° apart is treated as a dart tip, and both legs are replaced by a
   straight line across the dart mouth, using the larger allowance of the two
   neighbouring lines. Without this, the allowance dipped into the notch and
   pinched to about 0.1 cm at the dart mouth.
3. Each segment is sampled (straight lines → 2 points, curves → 33) and
   offset along per-sample normals. The outward side comes from the loop's
   signed area.
4. Corners: convex corners are mitred (miter limit 4·d, otherwise a bevel);
   concave corners are connected directly.
5. `dropPendantLoops` (before 2.): if the outline walk passes a vertex twice
   (a diamond dart hanging off a notch tip by one point, basicTopWithDarts
   front L36/L24/L23/L35 at the L13/L12 tip), the smaller cycle is dropped —
   otherwise `bridgeDarts` couldn't bridge the notch and the allowance dipped
   17 cm into it. Only that front changed in a regression over all patterns.
   `removeLoops` then cuts out self-intersection loops oriented against the
   outline. These come from concave corners and from large allowances next to
   short segments.
6. A change of allowance between smooth neighbouring lines shows as a small
   perpendicular step.

Verified exact on rectangles (both orientations, per-edge 7 mm/10 mm/4 cm), an
L-shape, a dart (bridged) vs. a shallow 90° notch (offset normally), and every
piece of `low_waist_skirt`.

UI: display toggle "Show seam allowance" (`showAllowance`, persisted, default
on). page.tsx computes `allowanceByPiece` → the PatternSvg `allowances` prop,
drawn as a green polygon inside each piece's `<g>` so it follows drags and
rotations. Merge markers appear as purple italic labels at the line midpoint
(screen only).

"✎ Specify line" (edit mode, `specify` state): reuses the merge overlay's
segment picker (`merge` prop with `specifyOverlaySegs`; green = line already
specified). Picking a line prefills the "Line type" and "Merge marker"
dropdowns; "Apply" commits a `lineSpec` edit and stays in the mode; "Done"
leaves it.

## Known fragilities

- **FIXED: browser freeze when merging parts aligned flush**
  (`intersectBeziers`, geometry.ts):
  - Subdividing two COINCIDENT segments yielded ~length/tol "crossings" (about
    1e6), and the O(n²) de-duplication hung.
  - Trigger: `findMergeCandidates` draws bridges to each candidate line's
    ends; once parts touch, a bridge to the far edge runs exactly ALONG the
    other part's edges.
  - Now straight × straight uses exact `intersectSegments`. A collinear overlap
    returns its two ends + midpoint, so `segCrossesAny` (which ignores hits at
    the bridge's own ends) treats "runs along an edge" as crossing. Curves
    keep subdivision with a 256-hit budget.
- **FIXED: random outline direction → jittering pieces.**
  - A closed outline has two faces through the seed vertex (inside and
    outside) with IDENTICAL |area|, traced in opposite directions.
    `extractOuterBoundary` picked with `a > bestArea`, so float rounding decided
    the loop direction, which flipped at isolated measurement values.
  - Merged and smoothed pieces store their lines in loop direction, so `L11`
    etc. were reversed there, and cut anchors (t along the stored path) landed
    mirrored. saddleSkirt.json: the front saddle jumped 5.6 → 8.1 cm at TaU
    73.2 / 74.6 / 76.7, and the back saddle 6.8 → 8.6 cm at seven values.
  - Fix: areas are compared with a relative tolerance (1e-9); ties prefer
    POSITIVE orientation, and the chosen loop is normalised to positive (old
    common case → saved edits keep their meaning).
  - Verified: no jumps in any piece over TaU 60–86, HueU 85–115 and HueT 17–24
    in 0.05 steps; old and new differ ONLY at the former spike values.
  - Debug recipe: sweep a measurement, then bisect the edit history between a
    good and a bad value, comparing piece bboxes per edit.
- **Dart topology switch in saddleSkirt_backPart** (analysed 2026-11-07):
  - Lines L13–L16 (one dart) exist when `abs(hAbn) < 4.5`; L24–L30 (two
    darts) exist when `abs(hAbn) >= 4.5`.
  - `hAbn = (TaU − HueU − 1)/4 − 1.5·waistform − 0.75·hipbones`, so the part
    has two darts iff `HueU − TaU ≥ 17 − 6·waistform − 3·hipbones` (≥ 8 cm with
    the default body form). The CSV sets 38/40 with every body-form option
    always give two darts; only edited waist/hip values flip it.
  - In one-dart mode the cut gives 3 pieces instead of 4, and _3 is a
    DIFFERENT physical piece. Every edit that names L24–L30 or piece _4 is
    skipped silently: in saddleSkirt.json, merges #11/#12 and the smoothings on
    their result.
  - saddleSkirt.json mixes both states: #11/#12 merge two-dart legs (L28/L27,
    L25/L24), while #49–#54 redo the merge with one-dart legs (L15/L14). Only
    one of the two groups can ever apply.
  - Fix ideas: make the part topology-stable (always define both darts and let
    the width go to 0 instead of using `condition`), and surface skipped edits
    in the UI instead of skipping them silently.

- Piece numbering depends on the centroid order and the piece count. Both can
  change with measurements or definition edits, and later edits on a piece then
  hit the wrong piece or get skipped.
- Anchors on piece-local names (`cut#2`, a repeated `L12`) are unreliable.
- Pieces carry no provenance beyond line names. Seam allowance on cut edges, or
  mapping a fragment back to its source line, would need per-segment metadata.

## Other edits

- **Rotate**: the center is a `SplitAnchor` (`resolveAnchorPoint`).
  `rotateGeometry` rotates points and path coordinates and recomputes the bbox.
  The live preview uses the same SVG `rotate(deg cx cy)` matrix as the commit.
- **Merge** (`findMergeCandidates`, `pullTogetherOffset`, `mergeGeometryPair`):
  candidate lines on other pieces are found by chord angle ≤ x°, length within
  ±y%, and bridge lines that don't cross the candidate piece. A merge removes
  both lines and stitches the two outlines with straight `merge` bridges. The
  merged piece is plot-only (not in the JSON editor).

## UI (`app/page.tsx`, `components/PatternSvg.tsx`)

- **Two pages, one component** (`view: "shop" | "canvas"`), synced with the
  URL hash `#/pattern/<name>`, so Back returns to the start page and a reload
  stays on the pattern:
  - **Start page** (`components/PatternShop.tsx`): a hero section (half the
    viewport; placeholder "lorem ipsum" / "dolor sit amet..") plus one product
    card per pattern file.
    - Pictures (`lib/patternImages.ts`): `patterndesigns/<name>Design.<ext>`
      and `patternthumbnails/<name>Thumbnail.<ext>`, ext png/jpg/jpeg/webp,
      at most one per kind (writing one removes the other extensions).
      `/api/pattern-images` lists them (`{name: {design?, thumbnail?}}`,
      value = mtime, used as `?v=` cache buster); `/api/pattern-images/
      [kind]/[name]` GET (404 if none) / PUT (raw bytes, Content-Type
      png/jpeg/webp, ≤ 15 MB) / DELETE. Page state `patternImages`,
      refreshed on mount, on returning to the start page and after uploads.
    - A card is a 2-slide carousel (design, then thumbnail) ONLY if a design
      picture exists; otherwise it shows just the thumbnail, without
      controls (or "No pattern preview yet"). Cards are keyed by the picture
      versions, so a new picture remounts them. The carousel controls don't
      open the card.
    - **Thumbnail** (`lib/thumbnail.ts`): every "Save & done" renders
      `plotPieces` (current measurements, edits applied) to an 800×600 PNG
      — allowance polygons lightly filled, seam/hem lines, circles; no aux
      lines or points — via SVG → `<img>` → canvas (browser only), and PUTs
      it. A failure is shown in the canvas header and does not block leaving
      edit mode. No parts → the old picture stays.
    - **Design picture**: uploaded / replaced / removed in edit mode under
      "Define pattern" → "Design picture" (needs a saved pattern file).
    - `openPattern(name)` re-opens the already loaded pattern without
      reloading (unsaved edits are kept); another pattern asks for confirmation
      if there are unsaved changes, then calls `handleLoadPattern`.
  - **Canvas page**: a header (← All patterns, pattern name, edit count,
    saved/unsaved), a left panel of `Collapsible` sections, and the plot.
    - Left panel: Measurements (collapsed by default, hint = measurement set),
      "Customize pattern" (always shown, NOT tailor-only; the
      `part_specific_user_definable_variables` of all loaded parts, one entry
      per name, `customVars`; changes are temporary overrides, see User
      variables) and
      Display (tailor only).
    - In pattern edit mode only, "Define pattern" (opened when edit mode is
      entered): one row per loaded part with "✎ Edit" (the edited part shows
      a disabled "✎ Editing") and ✕ (remove), then "+ Add part" and the edit
      count, "⧉ Copy pattern" and the "Design picture" block. There is no
      separate Save pattern button. The edited part's row also lists its
      derived pieces.
    - **Entering / leaving edit mode**: `enterPatternEdit` switches "show aux
      lines" and "show points" ON; `exitPatternEdit` switches both OFF (both
      persisted). The edit-column toggle is "✎ Edit pattern" / "✓ Save &
      done" (`handleSaveAndDone`): if `anythingUnsaved` it runs `saveAll`
      (dirty part JSON + pattern file; it returns the file name or null), and
      only on success updates the thumbnail and leaves edit mode; a failure
      is shown in "Define pattern".
    - **Edit-part mode** (`partEditing`; `editActive = patternEditMode &&
      partEditing && activeLoaded`): in pattern edit mode ONE part is always
      in it. An effect starts it (`startPartEdit`) for `activePartFile` (else
      the first loaded part) whenever it is off, so entering edit mode,
      removing the edited part or loading a pattern (`stopPartEdit`, which
      also cancels tools and the selection) re-enter it automatically.
      **Clicking a piece on the plot** (mouse down + up without moving;
      PatternSvg `onClickPart`, `liveDrag` ref) with no tool active edits
      the part it belongs to (`handlePlotClick` → `unitOfPiece` →
      `requestPartEdit(unit, piece)`, the piece gets selected); a drag still
      moves it. While no tool is active (`hoverSelect`), the hovered piece is
      filled (its outer outline path, which also makes the interior
      grabbable in edit mode).
      Another part's "✎ Edit" goes through `requestPartEdit`: if the edited
      part changed since `startPartEdit` (`partEditBaseline` ref: its JSON
      text + the edit history) and something is unsaved, the
      `ConfirmSaveModal` asks "Save changes in part and pattern?" — Save
      (`saveAll`, then switch; errors stay in the modal) / Don't save (switch,
      changes stay unsaved) / Cancel. ALL tool gating (`can*`, Name/Pin/Delete, Del key, plot
      drag via PatternSvg `editMode`) uses `editActive`, not
      `patternEditMode`. Plot clicks don't change `activePartFile` in this
      mode.
    - The edit column shows the tools and the part's JSON editor as two tabs
      (`partEditTab` "tools" | "json"), one visible at a time. The JSON tab
      widens the column (`.edit-column.json`, 420 px), expands a collapsed
      bar, is disabled while a tool is active, and has "Save part & pattern"
      (`handleSavePartAndPattern`, saves without leaving edit mode). It
      confirms "Part has been updated - save part and pattern?", then
      `saveAll` PUTs every loaded part with unsaved JSON over its own file,
      then the pattern file (asks for a name if there is none). There is no "save part as new file" any more. On
      phones it opens as a sheet above the bottom bar.
    - **Re-opening reads from disk**: `openPattern` on the current pattern
      re-loads it (`handleLoadPattern`) unless parts or edits are unsaved,
      and the hash sync on a page load does the same when the stored state
      is clean (`savedPatternSig` is persisted for this). Before, the
      browser-storage copy was shown and could hide saved files. The hash
      listeners call `loadPatternRef.current` (the mount-time copy persisted
      default state). Outside edit-part mode
      the column only shows a hint.
    - Above both tabs: "Highlight line" / "Highlight point" dropdowns
      (`hlLine`/`hlPoint`, "" = none, reset on `startPartEdit`) listing the
      lines/points DEFINED in the part's current JSON (`highlightOptions`;
      "(not drawn)" if absent from the base geometry). PatternSvg `highlight`
      draws the line blue (all fragments: `lineKind` strips `#n`/`~…`) and
      the point with a blue glow (`#hl-glow` filter) on every piece of the
      part, ignoring the aux/points toggles. Points dropped by a cut can't
      show. Hidden on phones.
    - Collapse states are not persisted.
  - There is no tab strip or Pattern tab any more; `activeTab` is gone (old
    stored values are ignored). The non-edit part list with highlighting was
    removed together with the Pattern tab.
- Left of the canvas: the `edit-column` = "✎ Edit pattern" / "✓ Save & done"
  toggle, with the collapsible edit-tools bar below it in edit mode.
- **Function reference** (tailor mode, right of the plot,
  `components/FunctionReference.tsx`, data in `lib/geoFunctionDocs.ts` —
  UPDATE IT when adding/changing an f: function in geometry.ts): one entry per
  f: function; hover/focus shows a tooltip card (signature, instructions,
  aliases, example) opening to the left over the plot; a click copies the
  example snippet. Collapsible to an "ƒ" button (not persisted); hidden on
  phones. Checked against the engine: lot offset +d on a left→right line lies
  below it; bare line numbers work only in the prolong functions.
- **Tailor mode** (`tailorMode`, persisted, default OFF; `TailorSwitch` at the
  top right of both pages):
  - Only when on are the Display section, the whole edit column (and
    therefore edit mode and "Define pattern"), and the Inspector rendered.
    The Inspector always starts collapsed.
  - Switching it off while editing calls `exitPatternEdit`.
- **Phones (≤ 700 px)**, the media block at the END of globals.css (it must
  stay last, because equal-specificity base rules defined later would
  override it):
  - Canvas page in one column: header, plot (full width, ≥ 72vh), then the
    settings panel.
  - The edit column becomes a fixed bottom icon bar: labels hidden, the
    collapse toggle hidden, tooltips "Name: description" via `title`, plus
    `aria-label`.
  - The active tool's `edit-options` open as a fixed sheet above the bar.

- `partEntries` (base geometry per loaded part) → `plotPieces =
  applyPatternEdits(...)` → `PatternSvg` draws one `<g>` per piece (click to
  select, drag = translate edit).
- Layout: the top bar (`plot-toolbar`) holds only the instruction text and
  🖨 Print (also outside edit mode). In edit mode, a collapsible
  **edit-tools sidebar** sits left of the canvas (`plot-body` → `aside.edit-bar`
  + `canvas-wrap`). It contains:
  - the tool buttons, generated from the `editTools` array (icon, label,
    onClick, enabled, active, title, danger?): Cut, Rotate, Merge, Specify,
    Move point, Draw line, Delete line, Smooth, Define, Name, Delete;
  - ↶ Undo (now only in edit mode);
  - `edit-options`: the ACTIVE tool's controls (Cut now / sub-mode switches /
    Apply / Merge now + merge tolerances / name field …), stacked vertically.
  When collapsed (`editBarCollapsed`, persisted), the bar is icon-only and the
  options are hidden. Starting a tool re-expands it (an effect on
  `toolBusy`). Add new tools to `editTools` + `toolBusy`, and put their
  controls in `edit-options`.
- Cut UI (`cut` state in page.tsx, `CutOverlay` in PatternSvg): click start,
  then end (both snapped onto the outline). Until "Cut now", four handles are
  draggable: start/end (re-snapped onto the outline on each move, re-anchored
  via `cutAnchorFromSnap`) and two control points, drawn as hollow squares with
  tangent lines (`handleCutMoveControl` → `chordRelative` → `CutBow`). A straight
  cut shows its controls at 1/3 and 2/3 of the chord (`STRAIGHT_CUT_BOW`).
  `normalizeCutBow` drops a bow that is effectively straight, so no `bow` is
  saved. The bow is chord-relative, so moving an endpoint keeps the curve's
  shape.
- Cut sub-modes (`cut.mode`: "draw" | "measure", toggled in the toolbar):
  - Measure mode measures **arc length along the outline loop** (it can pass
    corners onto the next seam), in the shorter direction toward the cursor.
    Helpers in split.ts: `buildArcTable`, `arcAt`, `pointAtArc`, `arcDistance`,
    `arcPolyline`. Units are cm.
  - Click a start point; the live distance is shown next to the cursor.
    Typing digits/`.`/`,` replaces it with the typed value (window keydown,
    ignored while focus is in an input). Enter marks the point at the typed
    distance in the current direction (at the cursor if nothing was typed);
    a click marks the clicked point; Esc clears the typed value, then cancels.
  - Each mark ends the measurement. Marks (`cut.marks`, stored as anchors like
    cut endpoints, drawn as orange diamonds M1, M2…) are temporary: they are
    discarded on Cut now/abort and are not saved in the pattern.
  - `snapCut` in PatternSvg snaps to marks and outline corners within
    2.5·unit, in both modes (placing and dragging cut endpoints). So the next
    measurement can start at a mark, and the cut line can start/end on marks.
  - Measure-mode state (start, hover, typed text) lives in PatternSvg and is
    reset when the mode changes.
- `selectedPlotPart` = piece id; `activePartFile` = root part shown in the JSON
  editor.
- **Print to PDF** (toolbar button, available in and out of edit mode →
  `components/PrintModal.tsx`; the logic is in `lib/pdf.ts`, no dependencies):
  - Settings: A4 / A3 / Letter, portrait (default) / landscape, margin 5–15 mm
    (slider, default 10). They are remembered for the session only.
  - Prints `plotPieces` (edits applied) at **1:1** (1 cm = 72/2.54 pt). It
    honours the display toggles: aux lines only if shown; points = markers +
    aux points if "show points" is on; allowance if "show seam allowance" is on.
  - Line styles on the tile pages:
    - seam allowance (cutting line): solid 0.8 pt;
    - pattern lines: dashed `[4 2.5]`;
    - **fold lines** (line type `fold`, `DrawPath.fold`): black long
      dash-dot `[9 2.5 1.2 2.5]`, drawn after the regular lines. They are not
      cut, so `emitAllowance` leaves out the allowance-polygon edges lying on a
      fold line (allowance 0, so the solid line would hide the dash-dot). The
      cutting line is then an open run ending at the fold's corners. The
      overview page adds a legend line when a fold exists;
    - aux lines: grey short dash-dot `[4 1.5 0.8 1.5]`;
    - page frame: dotted (`1 J [0 2.2]`, round caps on zero-length dashes).
  - The overview map draws thin solid lines instead. The tile layout includes
    the allowance extents. The overview page has a legend line.
  - Tiling: printable area = page − 2·margin. `layoutTiles` sizes the grid
    from the pattern bounds and centres the pattern in it. Tiles are named A1,
    A2… (row letter, column number). Tiles without ink are skipped.
  - Page 1 is an overview: info, a 5×5 cm test square, and an assembly map.
    Each tile page has a dashed trim frame, its label, and a footer naming its
    neighbours.
  - The PDF is hand-written: Béziers map to the native `c` operator; text uses
    standard Helvetica/Helvetica-Bold with WinAnsi encoding, and non-Latin-1
    characters become "?". The xref byte offsets assume every character is
    < 256.
  - There are no PDF tools on this machine (no poppler, no browser). The PDF was
    verified by checking xref offsets and stream lengths programmatically, plus
    a throwaway rasterizer that reassembled the tile pages into a PNG.
- `README.md` has more on formula parsing (expr-eval built-in name collisions).
