"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collectVariables, evaluatePart, mergeGeometries, type GeometryResult } from "@/lib/geometry";
import { samplePart } from "@/lib/samplePart";
import { checkedPartText } from "@/lib/partText";
import {
  MEASUREMENT_SETS,
  MEASUREMENT_SET_NAMES,
  MEASUREMENT_VARIABLE_NAMES,
} from "@/lib/measurementSets";
import {
  BODYFORM_VARIABLES,
  defaultBodyformSelections,
  resolveBodyformValues,
  type BodyformTable,
} from "@/lib/bodyformVariables";
import type { SizeSystem, VariableTables } from "@/lib/variableCsv";
import { evaluateCalculated, type CalculatedVariable } from "@/lib/calculatedVariables";
import { loadState, saveState, type StoredState } from "@/lib/storage";
import {
  allowanceTypeOf,
  DEFAULT_LINE_SPEC,
  formatAllowance,
  LINE_TYPES,
  MERGE_MARKERS,
  type LineType,
  type Measurements,
  type MergeMarker,
  type PartDef,
} from "@/lib/types";
import { seamAllowanceOutline } from "@/lib/allowance";
import { findSmoothRun, fitCubicToChain, SMOOTH_SKIP_MAX_CM } from "@/lib/smooth";
import { lineDeleteGroup, lineKindOf } from "@/lib/deleteLine";
import { drawnLineBezier, nextDrawnLineName, type DrawnLineType, type LineHit } from "@/lib/drawLine";
import { attachedLines, movablePoints, MOVE_POINT_MODES, type MovePointMode } from "@/lib/movePoint";
import type { MovePointHandle } from "@/components/MovePointLayer";
import { relativeMoveAfterDrag, relativeMoveForLines } from "@/lib/relativeMove";
import { pinPlacement } from "@/lib/pin";
import {
  evaluateDefinedPart,
  measureName,
  measureValues,
  parsePartDef,
  placementRightOf,
  rectangleTemplate,
  measureSection,
  type PartMeasure,
} from "@/lib/definePart";
import type { DefineMeasured } from "@/components/DefineLayer";
import {
  applyPatternEdits,
  pieceLabel,
  belongsToPart,
  migrateEdits,
  rootPartOf,
  patternSignature,
  buildPattern,
  type PatternFile,
  type PatternEdit,
  type PartPiece,
} from "@/lib/edits";
import {
  extractOuterBoundary,
  boundarySegments,
  buildCutBezier,
  chordRelative,
  normalizeCutBow,
  STRAIGHT_CUT_BOW,
  splitGeometry,
  parsePathBezier,
  nearestParamOnBezier,
  findMergeCandidates,
  pullTogetherOffset,
  type Vec2,
  type CutBow,
  type MergeSeg,
  type Bezier,
} from "@/lib/split";
import { PatternSvg } from "@/components/PatternSvg";
import { ConfirmSaveModal } from "@/components/ConfirmSaveModal";
import { NewPatternModal } from "@/components/NewPatternModal";
import type { PatternImageInfo } from "@/components/PatternShop";
import { renderThumbnailPng } from "@/lib/thumbnail";
import { usedMeasurements } from "@/lib/usedVariables";
import { clampToSpec, customOverridesFor, userVarErrors, userVarSpecs, userVarValues, type UserVarSpec } from "@/lib/userVars";
import {
  combinableTypesOf,
  describePartTypeChange,
  evaluateMatchedParts,
  partInfoOf,
  partTypeChange,
  usedMatchVariablesOf,
  type PartInfo,
} from "@/lib/matchVariables";
import { PrintModal } from "@/components/PrintModal";
import { PatternShop } from "@/components/PatternShop";
import { PartTypeShop } from "@/components/PartTypeShop";
import { describeEdit, editParts } from "@/lib/editLabels";
import { Collapsible } from "@/components/Collapsible";
import { TailorSwitch } from "@/components/TailorSwitch";
import { buildPatternPdf, type PrintSettings } from "@/lib/pdf";
import { AddPartModal } from "@/components/AddPartModal";
import InspectorPanel from "@/components/InspectorPanel";

/** One pattern part loaded into the editor and onto the plot. */
interface LoadedPart {
  file: string;
  text: string;
  savedText: string;
}

/** Validate that a part's JSON uses the current object format for points
 *  (not the old tuple format ["expr","expr"]), which would crash geometry.ts. */
function isUsablePartText(text: string | undefined): boolean {
  if (!text) return false;
  try {
    const p = JSON.parse(text);
    const first = Object.values(p.points ?? {})[0];
    return first == null || (!Array.isArray(first) && typeof first === "object");
  } catch {
    return false;
  }
}

type VariableSets = Record<string, string>;

const DEFAULT_SET = MEASUREMENT_SET_NAMES[0];
const DEFAULT_PART_FILE = "skirt";

// A new part "from scratch": the part-file sections, all empty.
const EMPTY_PART_TEXT = `{
  "part_specific_user_definable_variables": {},
  "local_variables": {},
  "points": {},
  "lines": {}
}
`;

function defaultVariableSets(): VariableSets {
  return Object.fromEntries(MEASUREMENT_VARIABLE_NAMES.map((n) => [n, DEFAULT_SET]));
}

export default function Home() {
  // All state starts with sensible defaults (safe for SSR).
  // The mount effect below immediately overwrites them from localStorage.
  // Which page is shown: the start page (pattern "shop") or the canvas page.
  // Synced with the URL hash ("#/pattern/<name>"), so Back returns to the start
  // page and a reload stays on the pattern.
  const [view, setView] = useState<"shop" | "canvas">("shop");
  // Collapsible sections of the canvas page's left panel (collapsed by default).
  const [measurementsOpen, setMeasurementsOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [defineSectionOpen, setDefineSectionOpen] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  // "Edit history" (tailor mode): open flag, the row under the mouse (its
  // parts are highlighted) and the last deleted edit (for "Restore").
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyHover, setHistoryHover] = useState<number | null>(null);
  const [removedEdit, setRemovedEdit] = useState<{ index: number; edit: PatternEdit; after: PatternEdit[] } | null>(null);
  // "Customize pattern" values: TEMPORARY overrides of the parts' user
  // variables (name → value). Never written into the part JSON, not persisted,
  // and cleared whenever a pattern is (re)opened, so the defaults of the
  // pattern definition apply again.
  const [customOverrides, setCustomOverrides] = useState<Record<string, number>>({});
  // Edit-part mode: inside pattern edit mode, a part (activePartFile) was picked
  // with its "Edit" button. Only then are the edit tools and the JSON editor
  // shown — as two tabs of the edit column, one visible at a time.
  const [partEditing, setPartEditing] = useState(false);
  const [partEditTab, setPartEditTab] = useState<"tools" | "json">("tools");
  // Edit-part mode: one defined line / point of the edited part to highlight
  // on the plot ("" = none).
  const [hlLine, setHlLine] = useState("");
  const [hlPoint, setHlPoint] = useState("");
  // JSON text of defined parts as typed in the JSON tab (by part id).
  const [definedTexts, setDefinedTexts] = useState<Record<string, string>>({});
  // Editing a defined part: the measurement (d_n) whose outline stretch is
  // highlighted on the plot ("" = none).
  const [hlMeasure, setHlMeasure] = useState("");
  // The parts currently loaded onto the plot. The editor shows one at a time
  // (activePartFile); every loaded part is rendered on the shared plot.
  const [loadedParts, setLoadedParts] = useState<LoadedPart[]>([]);
  const [activePartFile, setActivePartFile] = useState("");
  // Ordered edit history (moves, future splits) applied to the loaded parts.
  const [edits, setEdits] = useState<PatternEdit[]>([]);
  // The pattern file this combination was last loaded/saved as (for overwrite).
  const [currentPatternName, setCurrentPatternName] = useState("");
  const [selectedSet, setSelectedSet] = useState(DEFAULT_SET);
  const [measurements, setMeasurements] = useState<Measurements>(MEASUREMENT_SETS[DEFAULT_SET]);
  const [variableSets, setVariableSets] = useState<VariableSets>(defaultVariableSets);
  const [bodyformSelections, setBodyformSelections] = useState<Record<string, string>>(
    defaultBodyformSelections
  );

  // Variable tables (measurement sets + body-form options). Seeded from the
  // bundled defaults; the "Reload from CSV files" button replaces them with the
  // freshly-parsed contents of the on-disk CSVs.
  const [measurementSets, setMeasurementSets] =
    useState<Record<string, Measurements>>(MEASUREMENT_SETS);
  const [measurementVariableNames, setMeasurementVariableNames] =
    useState<string[]>(MEASUREMENT_VARIABLE_NAMES);
  const [bodyformVariables, setBodyformVariables] = useState<BodyformTable>(BODYFORM_VARIABLES);
  // Readable headline per measurement (first column of measurement_variables.csv).
  const [measurementDescriptions, setMeasurementDescriptions] = useState<Record<string, string>>({});
  // The measurement chosen in the Measurements dropdown (its input is shown,
  // its figure next to the plot). Default BrU.
  const [selectedMeasurement, setSelectedMeasurement] = useState("BrU");
  // Figures that failed to load (no assets/figurine_<var>.svg).
  const [missingFigures, setMissingFigures] = useState<Record<string, boolean>>({});
  // Formula-defined variables from calculated_variables.csv (see lib/calculatedVariables.ts).
  const [calculatedDefs, setCalculatedDefs] = useState<CalculatedVariable[]>([]);
  const [reloadStatus, setReloadStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  // Size types of measurement_variables.csv (International, European, …) and
  // the one used to label the sizes; the set keys never change.
  const [sizeSystems, setSizeSystems] = useState<SizeSystem[]>([]);
  const [sizeSystem, setSizeSystem] = useState("");
  const [reimportStatus, setReimportStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  const measurementSetNames = useMemo(() => Object.keys(measurementSets), [measurementSets]);
  // The chosen size type (else the first one); sizeLabel shows a set in it.
  const activeSizeSystem = sizeSystems.find((s) => s.name === sizeSystem) ?? sizeSystems[0] ?? null;
  const sizeLabel = (setKey: string) => activeSizeSystem?.labels[setKey] ?? setKey;
  const bodyformVariableNames = useMemo(() => Object.keys(bodyformVariables), [bodyformVariables]);

  const [showAuxLines, setShowAuxLines] = useState(false);
  const [showPoints, setShowPoints] = useState(true);
  const [showAllowance, setShowAllowance] = useState(true);
  const [editBarCollapsed, setEditBarCollapsed] = useState(false);
  // "Tailor mode" (switch at the top of the page, default off): only then are
  // the Display section, the edit-pattern tools and the Inspector shown.
  const [tailorMode, setTailorMode] = useState(false);

  // Ephemeral UI state — not persisted
  const [partFiles, setPartFiles] = useState<string[]>([]);
  // Part types / match variables of every part file (/api/part-info).
  const [partInfo, setPartInfo] = useState<Record<string, PartInfo>>({});
  const [patternFiles, setPatternFiles] = useState<string[]>([]);
  // Display titles from the patterns' `name` field (file name → title).
  const [patternTitles, setPatternTitles] = useState<Record<string, string>>({});
  // "Save part & pattern" in the JSON tab: busy flag + result line.
  const [savingAll, setSavingAll] = useState(false);
  const [saveAllStatus, setSaveAllStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  // Switching edit-part mode to another part while the current one has
  // changes: the part to switch to (→ "Save changes in part and pattern?").
  const [switchPartPrompt, setSwitchPartPrompt] = useState<string | null>(null);
  // "Copy pattern" (edit mode) and "New pattern" (start page, tailor mode).
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [newPatternModalOpen, setNewPatternModalOpen] = useState(false);
  const [editAfterCreate, setEditAfterCreate] = useState(false);
  // A part file just created via "+ Add part" → edit it (JSON tab) once loaded.
  const [editNewPart, setEditNewPart] = useState<string | null>(null);
  // Which start-page pictures exist (pattern file → kind → version).
  const [patternImages, setPatternImages] = useState<Record<string, PatternImageInfo> | undefined>(undefined);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  // Last-used print settings (kept for the session so the modal reopens with them).
  const [printSettings, setPrintSettings] = useState<PrintSettings>({
    format: "A4",
    orientation: "portrait",
    marginMm: 10,
  });
  // The part currently selected on the plot (highlighted, movable). Independent
  // of activePartFile so clearing the plot selection never empties the editor.
  const [selectedPlotPart, setSelectedPlotPart] = useState<string | null>(null);
  // Signature of the pattern as last loaded/saved — used to detect changes.
  const [savedPatternSig, setSavedPatternSig] = useState<string | null>(null);
  const [patternStatus, setPatternStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  // Whether the Pattern tab is in edit-mode (JSON editor + part dropdown visible).
  const [patternEditMode, setPatternEditMode] = useState(false);
  // Part whose lines are highlighted in blue on the plot (non-edit-mode only).
  const [highlightedPart, setHighlightedPart] = useState<string | null>(null);
  // In-progress cut. `part` is the piece being cut; `from`/`to` are the placed
  // boundary points (anchored by line + parameter t); `bow` curves the cut.
  // `mode` switches between drawing the cut line and measuring distances along
  // the outline; `marks` are the temporary points created by measuring (usable
  // as cut start/end points). Everything is discarded on "Cut now"/abort.
  const [cut, setCut] = useState<{
    part: string;
    mode: "draw" | "measure";
    marks: { line: string; t: number; point: Vec2 }[];
    from?: { line: string; t: number; point: Vec2 };
    to?: { line: string; t: number; point: Vec2 };
    bow?: CutBow;
  } | null>(null);
  // In-progress rotation. `part` is the piece; `center` is the rotation center
  // anchored on a seam (definition-relative t) once picked. The angle is chosen
  // by a click-hold-drag on the plot and committed on release.
  const [rotate, setRotate] = useState<{
    part: string;
    center?: { line: string; t: number; point: Vec2 };
  } | null>(null);
  // In-progress merge: `sel` is the first picked line; `cand` the matching line
  // chosen from the candidates. Tolerances x (angle°) and y (length %) are
  // configurable next to the button.
  const [merge, setMerge] = useState<{
    sel?: { pieceId: string; line: string };
    cand?: { pieceId: string; line: string };
  } | null>(null);
  const [mergeAngle, setMergeAngle] = useState(5);
  const [mergeLenPct, setMergeLenPct] = useState(10);
  // "Specify line" mode: `sel` is the picked line; `lineType`/`marker` are the
  // values in the dropdowns (prefilled from the line's current spec). The
  // allowance type follows from the line type (fold → fold-no-allowance).
  const [specify, setSpecify] = useState<{
    sel?: { pieceId: string; line: string };
    lineType: LineType;
    marker: MergeMarker | null;
  } | null>(null);
  // "Delete line" mode: the picked line (a path key of a piece), if any.
  const [lineDelete, setLineDelete] = useState<{ sel?: { pieceId: string; line: string } } | null>(null);
  // "Draw line" tool: the placed ends (anchored on lines: line + t along its
  // definition direction), the chord-relative bow, snapping and line type.
  const [drawLine, setDrawLine] = useState<{
    from?: LineHit;
    to?: LineHit;
    bow?: CutBow;
  } | null>(null);
  // Remembered between uses of the tool (not persisted).
  const [drawSnap, setDrawSnap] = useState(true);
  const [drawLineType, setDrawLineType] = useState<DrawnLineType>("seam");
  // "Move point" tool (active = true) and its mode (remembered, not persisted).
  const [movePointActive, setMovePointActive] = useState(false);
  const [movePointMode, setMovePointMode] = useState<MovePointMode>("relative");
  // "Smooth" mode: the piece and the outline lines picked so far (≥ 2
  // consecutive ones can be replaced by one fitted cubic).
  const [smooth, setSmooth] = useState<{ pieceId?: string; lines: string[] } | null>(null);
  // Inline "name this piece" editor: the piece and the text being typed.
  const [naming, setNaming] = useState<{ part: string; value: string } | null>(null);
  // "Pin to part": the part to pin, waiting for the host to be clicked.
  const [pinPick, setPinPick] = useState<{ part: string } | null>(null);
  // "Define part" mode: measure distances (d_1, d_2, …) on any outline, then
  // define a new part by a JSON formula that may use them. `json` null = show
  // the generated rectangle template; `point` is only for drawing the marks.
  const [define, setDefine] = useState<{
    mode: "measure" | "formula";
    kind: "absolute" | "relative";
    measures: (PartMeasure & { point: Vec2 })[];
    json: string | null;
    name: string;
  } | null>(null);

  // ── Persistence: write a snapshot of all current state plus any overrides ──

  function persist(overrides: Partial<StoredState> = {}) {
    // Values from the closure are the current React state at call time.
    // Overrides carry new values that were just computed in the same handler
    // (since setState is asynchronous and the closure still holds old values).
    saveState({
      loadedParts,
      activePartFile,
      edits,
      currentPatternName,
      savedPatternSig,
      selectedSet,
      measurements,
      variableSets,
      bodyformSelections,
      showAuxLines,
      showPoints,
      showAllowance,
      editBarCollapsed,
      tailorMode,
      sizeSystem,
      ...overrides,
    });
  }

  // ── Mount: restore from storage, then load the default part file if needed ──

  useEffect(() => {
    // Calculated variables (formulas over the measurements) come from the CSV.
    fetch("/api/variables", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: Partial<VariableTables>) => {
        setCalculatedDefs(d.calculatedVariables ?? []);
        applyMeasurementTables(d, loadState().selectedSet);
      })
      .catch(() => {});

    // Fetch available part files
    fetch("/api/parts")
      .then((r) => r.json())
      .then((files: string[]) => setPartFiles(files))
      .catch(() => {});

    // Fetch available pattern files
    fetch("/api/patterns")
      .then((r) => r.json())
      .then((files: string[]) => setPatternFiles(files))
      .catch(() => {});
    refreshPatternTitles();
    refreshPatternImages();

    // Restore persisted state
    const stored = loadState();

    if (stored.edits)                      setEdits(migrateEdits(stored.edits));
    if (stored.currentPatternName) {
      setCurrentPatternName(stored.currentPatternName);
    }
    if (stored.savedPatternSig) setSavedPatternSig(stored.savedPatternSig);
    if (stored.selectedSet)                setSelectedSet(stored.selectedSet);
    if (stored.measurements)               setMeasurements(stored.measurements);
    if (stored.variableSets)               setVariableSets(stored.variableSets);
    if (stored.bodyformSelections)         setBodyformSelections({ ...defaultBodyformSelections(), ...stored.bodyformSelections });
    if (stored.showAuxLines !== undefined) setShowAuxLines(stored.showAuxLines);
    if (stored.showPoints   !== undefined) setShowPoints(stored.showPoints);
    if (stored.showAllowance !== undefined) setShowAllowance(stored.showAllowance);
    if (stored.editBarCollapsed !== undefined) setEditBarCollapsed(stored.editBarCollapsed);
    if (stored.tailorMode !== undefined) setTailorMode(stored.tailorMode);
    if (stored.sizeSystem) setSizeSystem(stored.sizeSystem);

    // ── Restore the loaded parts ────────────────────────────────────────────
    // Prefer the new multi-part storage; otherwise migrate the old single-part
    // fields; otherwise load the default part fresh from disk.
    const usableStored = (stored.loadedParts ?? []).filter((p) => isUsablePartText(p.text));
    if (usableStored.length > 0) {
      setLoadedParts(usableStored);
      const active = usableStored.some((p) => p.file === stored.activePartFile)
        ? stored.activePartFile!
        : usableStored[0].file;
      setActivePartFile(active);
      return;
    }

    if (isUsablePartText(stored.partText)) {
      // Migrate legacy single-part storage into one loaded part.
      const file = stored.selectedPartFile || DEFAULT_PART_FILE;
      const part: LoadedPart = {
        file,
        text: stored.partText!,
        savedText: stored.lastSavedPartText ?? stored.partText!,
      };
      setLoadedParts([part]);
      setActivePartFile(file);
      saveState({ ...stored, loadedParts: [part], activePartFile: file });
      return;
    }

    // First visit, stale format, or invalid JSON — load the default part fresh.
    fetch(`/api/parts/${DEFAULT_PART_FILE}`)
      .then((r) => r.text())
      .then((text) => {
        const pretty = checkedPartText(text);
        const part: LoadedPart = { file: DEFAULT_PART_FILE, text: pretty, savedText: pretty };
        setLoadedParts([part]);
        setActivePartFile(DEFAULT_PART_FILE);
        saveState({ ...stored, loadedParts: [part], activePartFile: DEFAULT_PART_FILE });
      })
      .catch(() => {
        const fallback = JSON.stringify(samplePart, null, 2);
        const part: LoadedPart = { file: DEFAULT_PART_FILE, text: fallback, savedText: fallback };
        setLoadedParts([part]);
        setActivePartFile(DEFAULT_PART_FILE);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally runs once on mount only

  // ── Geometry pipeline (derived, not persisted) ────────────────────────────

  // Body-form selections resolve to numeric values bound to their variable names.
  const bodyformValues = useMemo(
    () => resolveBodyformValues(bodyformSelections, bodyformVariables),
    [bodyformSelections, bodyformVariables]
  );

  // Calculated variables: formulas over the measurements and body-form values,
  // evaluated here and then used like measurements everywhere.
  const calculated = useMemo(
    () => evaluateCalculated(calculatedDefs, { ...measurements, ...bodyformValues }),
    [calculatedDefs, measurements, bodyformValues]
  );

  // Measurements, body-form and calculated values share one namespace for
  // formula lookup.
  const variableValues = useMemo(
    () => ({ ...measurements, ...bodyformValues, ...calculated.values }),
    [measurements, bodyformValues, calculated]
  );

  // Evaluate every loaded part independently. Each part gets its own scope:
  // shared measurements + body-form values, plus that part's user-definable
  // variables (which take precedence on name clashes). We provide ALL known
  // values rather than only the formula-detected subset so that local_variables
  // and point formulas can reference any of them — even names that collide with
  // expr-eval built-ins (e.g. `length`), which the detector can't always see.
  // Any remaining detected-but-unknown name still defaults to 0 so partial edits
  // keep rendering.
  // Parse and evaluate each loaded part's BASE geometry (before edits). Edits
  // are replayed separately (below) so this only re-runs on text/measurement
  // changes, not on every move.
  //
  // Match variables (lib/matchVariables.ts): a line with
  // "definingMatchVariable" defines a variable = its length. A part listing
  // "used_match_variables" is evaluated only once loaded parts define all of
  // them (they are then in its scope); until then it has no geometry and is
  // not drawn (`missingMatch` names what is missing). Parts are evaluated in
  // rounds, so a part that uses match variables may define others itself.
  const partEval = useMemo(() => {
    const parsed = loadedParts.map((lp) => {
      let part: PartDef | null = null;
      let parseError: string | null = null;
      try {
        part = JSON.parse(lp.text) as PartDef;
      } catch (err) {
        parseError = (err as Error).message;
      }
      return { file: lp.file, part, parseError };
    });
    const evaluate = (part: PartDef, match: Measurements, points: Record<string, Vec2>): GeometryResult => {
      const s: Measurements = {
        ...variableValues,
        // Only the match variables this part declares (keeps the result
        // independent of the evaluation order).
        ...Object.fromEntries(usedMatchVariablesOf(part).map((v) => [v, match[v]])),
        // Plain numbers or {descriptor, value, minvalue, maxvalue} (clamped).
        ...userVarValues(part),
        // Temporary "Customize pattern" values, clamped to THIS part's limits.
        ...customOverridesFor(part, customOverrides),
      };
      // Safety net: an unexpected definition shape must show up as an
      // error, not crash the whole page.
      try {
        for (const v of collectVariables(part)) if (!(v in s)) s[v] = 0;
        let base = evaluatePart(part, s, points);
        const uvErrors = userVarErrors(part);
        if (Object.keys(uvErrors).length) base = { ...base, errors: { ...uvErrors, ...base.errors } };
        return base;
      } catch (err) {
        return {
          points: {}, paths: {}, lineTypes: {}, localValues: {}, bbox: null,
          errors: { definition: `Cannot evaluate this part: ${(err as Error).message}` },
        };
      }
    };
    // Dependency order, match points / variables, pins, circular-dependency
    // errors: lib/matchVariables.ts.
    const r = evaluateMatchedParts(
      parsed.map((p) => ({ file: p.file, part: p.part })),
      (part, values, points) => evaluate(part, values, points)
    );
    const entries = r.entries.map((e, i) => ({ ...e, parseError: parsed[i].parseError }));
    return { entries, matchValues: r.matchValues, matchPoints: r.matchPoints };
  }, [loadedParts, variableValues, customOverrides]);
  const partEntries = partEval.entries;
  const matchValues = partEval.matchValues;
  const matchPoints = partEval.matchPoints;

  // "Add <type>" above the plot: the types the loaded parts can be combined
  // with, if some part file is of that type.
  const shopTypes = useMemo(() => {
    const out: string[] = [];
    for (const e of partEntries)
      for (const t of e.part ? combinableTypesOf(e.part) : [])
        if (!out.includes(t) && Object.values(partInfo).some((i) => i.partTypes.includes(t))) out.push(t);
    return out;
  }, [partEntries, partInfo]);
  const blockedParts = useMemo(
    () =>
      partEntries
        .filter((e) => e.blocked)
        .map((e) => ({ file: e.file, missing: e.missingMatch, message: e.blocked!.message, error: e.blocked!.error })),
    [partEntries]
  );

  // Replay each part's edit history, expanding splits into separate pieces.
  // One loaded part becomes one piece (its file id) until a cut turns it into
  // derived parts (file_1, file_2, …; cutting file_2 again gives file_2_1, …),
  // each independently selectable, movable, rotatable and cuttable.
  const basePieces = useMemo(
    () =>
      partEntries
        .filter((e) => e.base)
        .map((e): PartPiece => ({ id: e.file, geometry: e.base!, ...(e.pinnedTo ? { pinnedTo: e.pinnedTo } : {}) })),
    [partEntries]
  );
  const plotEval = useMemo(() => {
    // variableValues: formula scope for parts defined in "Define part" mode.
    // editApplied[i] = false: edit i is currently skipped (no effect).
    const applied: boolean[] = [];
    const pieces = applyPatternEdits(basePieces, edits, variableValues, applied);
    return { pieces, applied };
  }, [basePieces, edits, variableValues]);
  const plotPieces = plotEval.pieces;
  const editApplied = plotEval.applied;
  // Edit history: piece id → its display name (if any) for the descriptions,
  // and the part(s) of the hovered row, highlighted on the plot.
  const historyLabel = (id: string): string => {
    const n = plotPieces.find((p) => p.id === id)?.name;
    return n ? `“${n}”` : id;
  };
  const historyHoverPart = historyHover != null && edits[historyHover] ? editParts(edits[historyHover])[0] : null;

  const loadedFiles = useMemo(() => loadedParts.map((p) => p.file), [loadedParts]);
  // Parts created with "Define part" (definePart edits) are edit targets like
  // the loaded part files: listed in "Define pattern", editable (tools + their
  // definition JSON), selectable by clicking them on the plot.
  const definedParts = useMemo(() => {
    const ids: string[] = [];
    for (const e of edits) if (e.type === "definePart" && !ids.includes(e.part)) ids.push(e.part);
    return ids;
  }, [edits]);
  const editUnits = useMemo(() => [...loadedFiles, ...definedParts], [loadedFiles, definedParts]);
  // The edit target a piece belongs to (a loaded file wins over a defined part
  // for pieces merged from both).
  const unitOfPiece = (id: string): string | null => rootPartOf(id, loadedFiles) ?? rootPartOf(id, definedParts);

  // Pinned combinations: for every piece, all pieces of its combination (the
  // host with everything pinned to it) — moved/rotated together.
  const pinGroups = useMemo(() => {
    const host = new Map(plotPieces.filter((p) => p.pinnedTo).map((p) => [p.id, p.pinnedTo!]));
    const rootOf = (id: string) => {
      let cur = id;
      for (let guard = 0; host.has(cur) && guard < 1000; guard++) cur = host.get(cur)!;
      return cur;
    };
    const byRoot = new Map<string, string[]>();
    for (const p of plotPieces) {
      const r = rootOf(p.id);
      byRoot.set(r, [...(byRoot.get(r) ?? []), p.id]);
    }
    const out: Record<string, string[]> = {};
    for (const p of plotPieces) out[p.id] = byRoot.get(rootOf(p.id))!;
    return out;
  }, [plotPieces]);

  // Display names of the current pieces (id → name), for the part lists.
  const pieceNames = useMemo(() => {
    const out: Record<string, string> = {};
    for (const p of plotPieces) if (p.name) out[p.id] = p.name;
    return out;
  }, [plotPieces]);

  // Derived parts (created by cuts/merges) currently on the plot, per loaded
  // part file, in natural order (file_1, file_2, file_2_1, …, file_10).
  const derivedPartsByFile = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const f of editUnits) {
      out[f] = plotPieces
        .map((p) => p.id)
        .filter((id) => id !== f && belongsToPart(id, f))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
    return out;
  }, [plotPieces, editUnits]);

  // Merge all pieces' geometry into one result drawn on a shared plot.
  const merged = useMemo(
    () => mergeGeometries(plotPieces.map((p) => ({ id: p.id, geometry: p.geometry }))),
    [plotPieces]
  );

  // The part currently shown in the editor (a loaded part / root, never a piece).
  const activeEntry = partEntries.find((p) => p.file === activePartFile) ?? null;
  const activeLoaded = loadedParts.find((p) => p.file === activePartFile) ?? null;
  // A defined part being edited: its definePart edit. Its JSON tab edits the
  // edit's `def` (saved with the pattern). `definedTexts` keeps the text as
  // typed (also while it isn't valid JSON); it is only shown while it still
  // matches the stored def (so undo shows the restored definition).
  const activeDefinedEdit = activeLoaded
    ? null
    : (edits.find((e) => e.type === "definePart" && e.part === activePartFile) as
        | Extract<PatternEdit, { type: "definePart" }>
        | undefined) ?? null;
  const definedJson = useMemo(() => {
    if (!activeDefinedEdit) return { text: "", error: null as string | null };
    const stored = JSON.stringify(activeDefinedEdit.def, null, 2);
    const typed = definedTexts[activeDefinedEdit.part];
    if (typed == null) return { text: stored, error: null };
    try {
      const parsed = JSON.parse(typed);
      return JSON.stringify(parsed) === JSON.stringify(activeDefinedEdit.def)
        ? { text: typed, error: null }
        : { text: stored, error: null };
    } catch (err) {
      return { text: typed, error: (err as Error).message };
    }
  }, [activeDefinedEdit, definedTexts]);
  const activeParseError = activeDefinedEdit ? definedJson.error : activeEntry?.parseError ?? null;
  const activeText = activeLoaded?.text ?? definedJson.text;
  // Edit-part mode is on: all edit tools, plot dragging and the JSON editor work.
  const editActive = patternEditMode && partEditing && (activeLoaded != null || activeDefinedEdit != null);

  // How many loaded parts define each user-definable variable name. Used to flag
  // variables that are shared across parts (an edit applies to all of them).
  const varPartCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const pg of partEntries) {
      for (const k of Object.keys(pg.part?.part_specific_user_definable_variables ?? {})) {
        counts[k] = (counts[k] ?? 0) + 1;
      }
    }
    return counts;
  }, [partEntries]);

  // "Customize pattern": the user-definable variables of ALL loaded parts, one
  // entry per name (a change updates every part defining it).
  // The value / descriptor come from the first part defining the name; the
  // limits are combined (the narrowest range of all parts defining it).
  const customVars = useMemo(() => {
    const out: Record<string, UserVarSpec & { defaultValue: number }> = {};
    for (const pg of partEntries) {
      for (const [k, spec] of Object.entries(userVarSpecs(pg.part))) {
        const cur = out[k];
        if (!cur) {
          out[k] = { ...spec, defaultValue: spec.value };
          continue;
        }
        if (!cur.descriptor && spec.descriptor) cur.descriptor = spec.descriptor;
        if (spec.min !== undefined) cur.min = cur.min === undefined ? spec.min : Math.max(cur.min, spec.min);
        if (spec.max !== undefined) cur.max = cur.max === undefined ? spec.max : Math.min(cur.max, spec.max);
      }
    }
    // Shown value: the temporary override, if any.
    for (const [k, v] of Object.entries(customOverrides)) if (out[k]) out[k].value = v;
    return Object.entries(out);
  }, [partEntries, customOverrides]);
  const anyCustomOverride = customVars.some(([, s]) => s.value !== s.defaultValue);

  const formulaErrors = Object.entries(merged.errors);

  // Save button is enabled only when the active part's editor content differs
  // from the last file load or save (i.e., there are unsaved changes).
  const isDirty = activeLoaded != null && activeLoaded.text !== activeLoaded.savedText;

  // Highlight dropdowns: the lines / points DEFINED in the edited part (from
  // its current JSON), flagged when they aren't drawn for these measurements
  // (failed formula or a false `condition`).
  const highlightOptions = useMemo(() => {
    const entry = partEntries.find((pe) => pe.file === activePartFile);
    const def = entry?.part ?? activeDefinedEdit?.def;
    if (!def) return { lines: [], points: [] };
    // A defined part's own geometry (if it still exists unmerged).
    const base = entry ? entry.base : plotPieces.find((pp) => pp.id === activePartFile)?.geometry ?? null;
    return {
      lines: Object.keys(def.lines ?? {}).map((n) => ({ name: n, shown: !!base?.paths[n] })),
      points: Object.keys(def.points ?? {}).map((n) => ({ name: n, shown: !!base?.points[n] })),
    };
  }, [partEntries, activePartFile, activeDefinedEdit, plotPieces]);
  // Editing a defined part: its measurements d_n with the value the part uses
  // and the outline stretch each relative one was measured along. Values come
  // from the pieces as they were at the definePart edit (as in the replay);
  // the stretch is drawn on the CURRENT piece if it still exists (so it sits
  // where the part is now), else on the piece as it was then.
  const definedMeasures = useMemo(() => {
    if (!activeDefinedEdit) return [];
    const idx = edits.indexOf(activeDefinedEdit);
    const then = new Map(
      applyPatternEdits(basePieces, edits.slice(0, Math.max(0, idx)), variableValues).map((pc) => [pc.id, pc])
    );
    return activeDefinedEdit.measures.map((m) => {
      if (m.kind === "absolute") return { name: m.name, kind: m.kind, value: m.value, piece: null, section: null, historical: false };
      const atDef = then.get(m.part);
      const value = (atDef && measureSection(atDef.geometry, m.from, m.to, m.long)?.length) ?? m.value;
      const now = plotPieces.find((pc) => pc.id === m.part);
      const onPiece = now ?? atDef;
      const section = onPiece ? measureSection(onPiece.geometry, m.from, m.to, m.long) : null;
      return {
        name: m.name,
        kind: m.kind,
        value,
        piece: onPiece ? pieceLabel(onPiece) : m.part,
        section,
        historical: !now && !!atDef,
      };
    });
  }, [activeDefinedEdit, edits, basePieces, variableValues, plotPieces]);
  const hlMeasureInfo = definedMeasures.find((m) => m.name === hlMeasure) ?? null;
  const measureHighlight =
    editActive && hlMeasureInfo?.section
      ? { points: hlMeasureInfo.section.points, label: `${hlMeasureInfo.name} = ${hlMeasureInfo.value.toFixed(1)} cm` }
      : null;

  const hlLineValid = highlightOptions.lines.some((o) => o.name === hlLine) ? hlLine : "";
  const hlPointValid = highlightOptions.points.some((o) => o.name === hlPoint) ? hlPoint : "";

  // The pieces drawn on the plot (edits already applied) — selectable groups.
  const plotParts = plotPieces;

  // ── Cut (split) derived state ──────────────────────────────────────────────

  // The currently-selected piece and whether it forms a closed outline (only a
  // closed outline can be cut). Used to enable the scissors button.
  const selectedPiece = useMemo(
    () => plotPieces.find((p) => p.id === selectedPlotPart) ?? null,
    [plotPieces, selectedPlotPart]
  );
  const selectedCuttable = useMemo(
    () => (selectedPiece ? extractOuterBoundary(boundarySegments(selectedPiece.geometry)).ok : false),
    [selectedPiece]
  );
  // Only one edit tool (cut / rotate / merge / specify / smooth) at a time.
  const toolBusy =
    cut != null || rotate != null || merge != null || specify != null || lineDelete != null || drawLine != null || movePointActive || smooth != null || naming != null || define != null ||
    pinPick != null;
  const canCut = editActive && !toolBusy && selectedPiece != null && selectedCuttable;
  const canRotate = editActive && !toolBusy && selectedPiece != null && selectedCuttable;
  const canMerge = editActive && !toolBusy && plotPieces.length >= 2;
  const canSpecify = editActive && !toolBusy && plotPieces.length > 0;
  const canSmooth = editActive && !toolBusy && plotPieces.length > 0;
  const canDeleteLine = editActive && !toolBusy && plotPieces.length > 0;
  const canDrawLine = editActive && !toolBusy && plotPieces.length > 0;
  const canMovePoint = editActive && !toolBusy && plotPieces.length > 0;
  const canDefine = editActive && !toolBusy && plotPieces.length > 0;

  // ── Edit-tools sidebar ─────────────────────────────────────────────────────
  // Starting a tool re-expands the bar so its controls (Cut now, Apply, …) are
  // visible; collapsing while a tool runs is respected.
  useEffect(() => {
    if (toolBusy) setEditBarCollapsed(false);
  }, [toolBusy]);

  // Switching tailor mode off also leaves edit mode (its tools disappear).
  function toggleTailorMode() {
    const next = !tailorMode;
    setTailorMode(next);
    if (!next && patternEditMode) exitPatternEdit();
    persist({ tailorMode: next });
  }

  function toggleEditBar() {
    const next = !editBarCollapsed;
    setEditBarCollapsed(next);
    persist({ editBarCollapsed: next });
  }

  // Edit-part tabs. The JSON tab needs room, so it expands a collapsed panel.
  function selectPartEditTab(tab: "tools" | "json") {
    setPartEditTab(tab);
    if (tab === "json" && editBarCollapsed) toggleEditBar();
  }

  const editTools: {
    key: string;
    icon: string;
    label: string;
    onClick: () => void;
    enabled: boolean;
    active: boolean;
    title: string;
    danger?: boolean;
  }[] = [
    {
      key: "cut", icon: "✂", label: "Cut part", onClick: startCut, enabled: canCut, active: cut != null,
      title: canCut ? "Cut the selected part along a line" : "Select a part with a closed outline to cut it",
    },
    {
      key: "rotate", icon: "↻", label: "Rotate part", onClick: startRotate, enabled: canRotate, active: rotate != null,
      title: canRotate ? "Rotate the selected part around a point" : "Select a part with a closed outline to rotate it",
    },
    {
      key: "merge", icon: "⧉", label: "Merge parts", onClick: startMerge, enabled: canMerge, active: merge != null,
      title: canMerge ? "Merge two parts along a line" : "Load at least two parts to merge",
    },
    {
      key: "specify", icon: "✎", label: "Specify line", onClick: startSpecify, enabled: canSpecify, active: specify != null,
      title: "Set a line's type (seam allowance) and merge marker",
    },
    {
      key: "movePoint", icon: "✥", label: "Move point", onClick: () => canMovePoint && setMovePointActive(true),
      enabled: canMovePoint, active: movePointActive,
      title: "Drag a start / end point of the part's lines to a new position",
    },
    {
      key: "drawLine", icon: "✏", label: "Draw line", onClick: startDrawLine, enabled: canDrawLine,
      active: drawLine != null,
      title: "Draw a new line between two points on lines of a part",
    },
    {
      key: "deleteLine", icon: "⌫", label: "Delete line", onClick: startLineDelete, enabled: canDeleteLine,
      active: lineDelete != null, danger: true,
      title: "Delete a line of a part (seam, hem or aux line)",
    },
    {
      key: "smooth", icon: "〰", label: "Smooth lines", onClick: startSmooth, enabled: canSmooth, active: smooth != null,
      title: "Replace consecutive outline lines by one smooth curve",
    },
    {
      key: "define", icon: "📐", label: "Define part", onClick: startDefine, enabled: canDefine, active: define != null,
      title: "Define a new pattern part from measurements and a formula",
    },
    {
      key: "name", icon: "🏷", label: "Name part", onClick: startNaming,
      enabled: editActive && !toolBusy && selectedPiece != null, active: naming != null,
      title: selectedPiece ? "Give the selected part a display name" : "Select a part on the plot first",
    },
    selectedPiece?.pinnedTo
      ? {
          key: "pin", icon: "📌", label: "Unpin part", onClick: unpinSelected,
          enabled: editActive && !toolBusy, active: false,
          title: `Release ${pieceLabel(selectedPiece)} from ${pieceLabel(plotPieces.find((p) => p.id === selectedPiece.pinnedTo) ?? { id: selectedPiece.pinnedTo })}`,
        }
      : {
          key: "pin", icon: "📌", label: "Pin to part", onClick: startPin,
          enabled: editActive && !toolBusy && selectedPiece != null && plotPieces.length >= 2, active: pinPick != null,
          title: selectedPiece
            ? "Pin the selected part (e.g. a button hole) to the part it lies on — they then move and rotate together"
            : "Select a part on the plot first",
        },
    {
      key: "delete", icon: "🗑", label: "Delete part", onClick: handleDeleteSelected,
      enabled: editActive && !toolBusy && selectedPiece != null, active: false, danger: true,
      title: selectedPiece
        ? `Delete ${pieceLabel(selectedPiece)} (Del key) — undo brings it back`
        : "Select a part on the plot first",
    },
  ];

  // The piece being cut and its outline loop (to snap clicks onto).
  const cutPiece = useMemo(
    () => (cut ? plotPieces.find((p) => p.id === cut.part) ?? null : null),
    [cut, plotPieces]
  );
  const cutLoop = useMemo(
    () => (cutPiece ? extractOuterBoundary(boundarySegments(cutPiece.geometry)).loop : []),
    [cutPiece]
  );
  const cutPhase: "start" | "end" | "adjust" =
    !cut ? "start" : !cut.from ? "start" : !cut.to ? "end" : "adjust";
  // Preview curve between the two placed points (with any bow).
  const cutPreview = useMemo(
    () => (cut?.from && cut?.to ? buildCutBezier(cut.from.point, cut.to.point, cut.bow) : null),
    [cut]
  );
  // Positions of the two draggable control handles. A straight cut (no bow)
  // shows them on the chord at 1/3 and 2/3.
  const cutControls = useMemo((): [Vec2, Vec2] | null => {
    if (!cut?.from || !cut?.to) return null;
    const b = buildCutBezier(cut.from.point, cut.to.point, cut.bow ?? STRAIGHT_CUT_BOW);
    return [b[1], b[2]];
  }, [cut]);
  // Would this cut actually divide the part? (Reuses the real split logic.)
  const cutValid = useMemo(() => {
    if (!cut?.from || !cut?.to || !cutPiece) return false;
    return (
      splitGeometry(
        cutPiece.geometry,
        { line: cut.from.line, t: cut.from.t },
        { line: cut.to.line, t: cut.to.t },
        cut.bow
      ) != null
    );
  }, [cut, cutPiece]);
  const cutInstruction =
    cut?.mode === "measure"
      ? "Measure: click a start point on the outline, then move along it — the distance is shown at the cursor. Click, or type a value (cm) + Enter, to mark the point. Esc cancels."
      : cutPhase === "start"
      ? "Draw a line where to cut the part: first, the start point (snaps to marks)."
      : cutPhase === "end"
      ? "…and now the end point."
      : "Drag the start/end points along the outline, or the two hollow control points to curve the cut — then press “Cut now”.";

  // ── Rotate derived state ───────────────────────────────────────────────────
  const rotatePiece = useMemo(
    () => (rotate ? plotPieces.find((p) => p.id === rotate.part) ?? null : null),
    [rotate, plotPieces]
  );
  const rotateLoop = useMemo(
    () => (rotatePiece ? extractOuterBoundary(boundarySegments(rotatePiece.geometry)).loop : []),
    [rotatePiece]
  );
  const rotateInstruction = !rotate
    ? ""
    : !rotate.center
    ? "Select the rotation center: click a point on a seam."
    : "Click and hold, then drag to rotate the part around the center.";

  // ── Merge derived state ────────────────────────────────────────────────────
  // Outer-boundary segments of every piece (for the merge hover/pick overlay).
  const allOutlineSegs = useMemo(() => {
    const segs: { pieceId: string; line: string; bezier: import("@/lib/split").Bezier }[] = [];
    for (const p of plotPieces) {
      const ob = extractOuterBoundary(boundarySegments(p.geometry));
      if (ob.ok) for (const s of ob.loop) segs.push({ pieceId: p.id, line: s.line, bezier: s.bezier });
    }
    return segs;
  }, [plotPieces]);

  // Candidate lines for the currently selected line.
  const mergeCandidates: MergeSeg[] = useMemo(() => {
    if (!merge?.sel) return [];
    return findMergeCandidates(plotPieces, merge.sel.pieceId, merge.sel.line, mergeAngle, mergeLenPct);
  }, [merge?.sel, plotPieces, mergeAngle, mergeLenPct]);

  // Role-tagged segments handed to the plot overlay.
  const mergeOverlaySegs = useMemo(() => {
    if (!merge) return [];
    const candSet = new Set(mergeCandidates.map((c) => `${c.pieceId}::${c.line}`));
    const selKey = merge.sel ? `${merge.sel.pieceId}::${merge.sel.line}` : null;
    const candKey = merge.cand ? `${merge.cand.pieceId}::${merge.cand.line}` : null;
    return allOutlineSegs.map((s) => {
      const key = `${s.pieceId}::${s.line}`;
      let role: "plain" | "selected" | "candidate" | "chosen" | "dim" = "plain";
      let clickable = false;
      if (!merge.sel) {
        role = "plain"; clickable = true; // phase 1: pick any line
      } else if (key === selKey) {
        role = "selected";
      } else if (key === candKey) {
        role = "chosen"; clickable = true;
      } else if (candSet.has(key)) {
        role = "candidate"; clickable = true;
      } else {
        role = "dim";
      }
      return { key, bezier: s.bezier, role, clickable };
    });
  }, [merge, mergeCandidates, allOutlineSegs]);

  // ── Specify-line derived state ─────────────────────────────────────────────
  // Every outline line is pickable; lines that already have a non-default spec
  // are shown green, the picked line highlighted.
  const specifyOverlaySegs = useMemo(() => {
    if (!specify) return [];
    const selKey = specify.sel ? `${specify.sel.pieceId}::${specify.sel.line}` : null;
    const geomById = new Map(plotPieces.map((p) => [p.id, p.geometry]));
    const roleOf = (pieceId: string, line: string): "plain" | "selected" | "candidate" => {
      const key = `${pieceId}::${line}`;
      const spec = geomById.get(pieceId)?.lineSpecs?.[line];
      const specified = !!spec && (spec.lineType !== "seam" || spec.marker != null);
      return key === selKey ? "selected" : specified ? "candidate" : "plain";
    };
    const segs: { key: string; bezier: Bezier; role: "plain" | "selected" | "candidate"; clickable: boolean; aux?: boolean; marker?: boolean }[] =
      allOutlineSegs.map((s) => ({ key: `${s.pieceId}::${s.line}`, bezier: s.bezier, role: roleOf(s.pieceId, s.line), clickable: true }));
    // Also the lines off the outline: markers (so they can be changed back)
    // and aux lines while shown (so they can become markers).
    const taken = new Set(segs.map((x) => x.key));
    for (const p of plotPieces) {
      for (const [line, d] of Object.entries(p.geometry.paths)) {
        const key = `${p.id}::${line}`;
        if (taken.has(key)) continue;
        const lt = p.geometry.lineTypes[line];
        if (lt === "aux" && !showAuxLines) continue;
        const bezier = parsePathBezier(d);
        if (!bezier) continue;
        segs.push({ key, bezier, role: roleOf(p.id, line), clickable: true, aux: lt === "aux", marker: lt === "marker" });
      }
    }
    return segs;
  }, [specify, allOutlineSegs, plotPieces, showAuxLines]);

  const specifyInstruction = !specify
    ? ""
    : !specify.sel
    ? "Specify line: click a line on the plot (green = already specified)."
    : `Line ${specify.sel.line} of ${specify.sel.pieceId}: choose its type and merge marker, then “Apply”.`;

  // ── Smooth derived state ───────────────────────────────────────────────────
  const smoothPiece = smooth?.pieceId ? plotPieces.find((p) => p.id === smooth.pieceId) ?? null : null;
  // The run for the current selection (incl. auto-included short gap lines)
  // and its fitted curve; both null unless the selection is a valid run.
  const smoothRun = useMemo(
    () => (smooth && smoothPiece ? findSmoothRun(smoothPiece.geometry, smooth.lines) : null),
    [smooth, smoothPiece]
  );
  const smoothCurve = useMemo(() => (smoothRun ? fitCubicToChain(smoothRun.segs) : null), [smoothRun]);
  // ── Delete-line derived state ──────────────────────────────────────────────
  // Every drawn line of every piece is pickable (aux lines only while shown).
  // The picked line is highlighted with everything deleted together with it
  // (e.g. all segments of a circle arc).
  const lineDeleteOverlaySegs = useMemo(() => {
    if (!lineDelete) return [];
    const selPiece = lineDelete.sel ? plotPieces.find((p) => p.id === lineDelete.sel!.pieceId) : undefined;
    const selKeys = new Set(
      selPiece && lineDelete.sel
        ? lineDeleteGroup(selPiece.geometry, lineDelete.sel.line).map((k) => `${selPiece.id}::${k}`)
        : []
    );
    const segs: { key: string; bezier: Bezier; role: "plain" | "selected"; clickable: boolean; aux: boolean; marker: boolean }[] = [];
    for (const p of plotPieces) {
      for (const [line, d] of Object.entries(p.geometry.paths)) {
        const aux = p.geometry.lineTypes[line] === "aux";
        if (aux && !showAuxLines) continue;
        const bezier = parsePathBezier(d);
        if (!bezier) continue;
        const key = `${p.id}::${line}`;
        const marker = p.geometry.lineTypes[line] === "marker";
        segs.push({ key, bezier, role: selKeys.has(key) ? "selected" : "plain", clickable: true, aux, marker });
      }
    }
    return segs;
  }, [lineDelete, plotPieces, showAuxLines]);

  const lineDeleteInstruction = !lineDelete
    ? ""
    : !lineDelete.sel
    ? "Delete line: click the line to delete."
    : `Delete line ${lineKindOf(lineDelete.sel.line)} of ${lineDelete.sel.pieceId}? Click “Delete line” (or pick another line).`;

  const smoothOverlaySegs = useMemo(() => {
    if (!smooth) return [];
    const chosen = new Set(smoothRun ? smoothRun.lines : smooth.lines);
    const segs = allOutlineSegs.map((s) => {
      const mine = s.pieceId === smooth.pieceId;
      const role: "plain" | "selected" | "dim" =
        mine && chosen.has(s.line) ? "selected" : smooth.pieceId && !mine ? "dim" : "plain";
      return { key: `${s.pieceId}::${s.line}`, bezier: s.bezier, role, clickable: true };
    });
    // Live preview of the smoothed curve (orange, not clickable).
    return smoothCurve
      ? [...segs, { key: "__smooth_preview", bezier: smoothCurve, role: "chosen" as const, clickable: false }]
      : segs;
  }, [smooth, smoothRun, allOutlineSegs, smoothCurve]);

  const smoothInstruction = !smooth
    ? ""
    : smooth.lines.length < 2
    ? `Smooth: click at least 2 consecutive outline lines of one part (click again to deselect). Lines ≤ ${SMOOTH_SKIP_MAX_CM} cm between them are included automatically.`
    : smoothRun && smoothCurve
    ? `${smoothRun.lines.length} lines selected${
        smoothRun.lines.length > smooth.lines.length
          ? ` (${smoothRun.lines.length - smooth.lines.length} short one${smoothRun.lines.length - smooth.lines.length === 1 ? "" : "s"} auto-included)`
          : ""
      } — the orange curve previews the result. Press “Smooth now”.`
    : `The selected lines must be consecutive along the outline (gaps of lines ≤ ${SMOOTH_SKIP_MAX_CM} cm are fine) and not the whole outline.`;

  // ── Define-line derived state ──────────────────────────────────────────────
  // Outer outlines of all pieces (measurable in define mode).
  const defineLoops = useMemo(() => {
    if (!define) return [];
    const out: { pieceId: string; loop: import("@/lib/split").BoundarySeg[] }[] = [];
    for (const p of plotPieces) {
      const ob = extractOuterBoundary(boundarySegments(p.geometry));
      if (ob.ok) out.push({ pieceId: p.id, loop: ob.loop });
    }
    return out;
  }, [define != null, plotPieces]); // eslint-disable-line react-hooks/exhaustive-deps
  // Current values of d_1 … (relative ones re-measured on the current pieces).
  const defineValues = useMemo(() => {
    if (!define) return {};
    const byId = new Map(plotPieces.map((p) => [p.id, p.geometry]));
    return measureValues(define.measures, byId);
  }, [define, plotPieces]);
  const defineTemplate = useMemo(
    () => JSON.stringify(rectangleTemplate((define?.measures ?? []).map((m) => m.name)), null, 2),
    [define?.measures]
  );
  const defineText = define ? define.json ?? defineTemplate : "";
  const defineParsed = useMemo(() => (define ? parsePartDef(defineText) : null), [define, defineText]);
  const defineAt = useMemo(() => placementRightOf(plotPieces), [plotPieces]);
  // Live preview of the part (exactly what "Save part" will add).
  const definePreview = useMemo(
    () =>
      defineParsed?.def ? evaluateDefinedPart(defineParsed.def, defineValues, variableValues, defineAt) : null,
    [defineParsed, defineValues, variableValues, defineAt]
  );
  const defineEvalErrors = definePreview ? Object.entries(definePreview.errors) : [];
  const nextMeasureName = measureName((define?.measures.length ?? 0) + 1);

  const defineInstruction = !define
    ? ""
    : define.mode === "measure"
    ? `Define part · measure (${define.kind}): click a start point on any outline, then click the end point — or type a distance (cm) + Enter. It becomes ${nextMeasureName}. Esc cancels.`
    : "Define part by formula: edit the part definition below — formulas may use d_1, d_2, … and body measurements. The blue dashed preview shows the result.";

  // Seam-allowance polygons per piece for the plot.
  const allowanceByPiece = useMemo(() => {
    if (!showAllowance) return {};
    const out: Record<string, Vec2[]> = {};
    for (const p of plotPieces) {
      const poly = seamAllowanceOutline(p.geometry);
      if (poly) out[p.id] = poly;
    }
    return out;
  }, [plotPieces, showAllowance]);

  const mergeInstruction = !merge
    ? ""
    : !merge.sel
    ? "Merge: click a line on a part."
    : !merge.cand
    ? mergeCandidates.length === 0
      ? "No matching lines found — adjust the ° / % tolerances."
      : "Pick a matching line (green) to merge with."
    : "“Pull together” to align the parts, then “Merge now”.";

  // The current pattern (loaded parts + edits) differs from the last save?
  const currentPatternSig = patternSignature(loadedParts.map((p) => p.file), edits);
  const patternDirty = savedPatternSig != null && currentPatternSig !== savedPatternSig;
  const anyPartDirty = loadedParts.some((p) => p.text !== p.savedText);
  // Anything "Save part & pattern" would write (a never-saved pattern counts).
  const anythingUnsaved = anyPartDirty || patternDirty || !currentPatternName || savedPatternSig == null;

  // ── Event handlers (each calls persist() with the new values) ─────────────

  // Enter pattern edit mode: shows "Define pattern" (the part list), opened.
  // A part is put into edit-part mode automatically (effect below), and aux
  // lines + points are switched on (off again on leaving).
  // Clear the blue name-highlight, which is a non-edit-mode affordance.
  function enterPatternEdit() {
    setPatternEditMode(true);
    setPartEditing(false);
    setHighlightedPart(null);
    setDefineSectionOpen(true);
    setShowAuxLines(true);
    setShowPoints(true);
    persist({ showAuxLines: true, showPoints: true });
  }

  function exitPatternEdit() {
    setPatternEditMode(false);
    stopPartEdit();
    setSwitchPartPrompt(null);
    setShowAuxLines(false);
    setShowPoints(false);
    persist({ showAuxLines: false, showPoints: false });
  }

  // In pattern edit mode one loaded part is always in edit-part mode: the
  // active part if it is loaded, else the first one. Covers entering edit
  // mode, removing the edited part and loading another pattern.
  useEffect(() => {
    if (!patternEditMode || partEditing || editUnits.length === 0) return;
    const file = editUnits.includes(activePartFile) ? activePartFile : editUnits[0];
    startPartEdit(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patternEditMode, partEditing, editUnits, activePartFile]);

  useEffect(() => {
    if (!editNewPart || !loadedParts.some((lp) => lp.file === editNewPart)) return;
    const file = editNewPart;
    setEditNewPart(null);
    if (patternEditMode) requestPartEdit(file, undefined, "json");
    else handleSelectPart(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editNewPart, loadedParts]);

  // A pattern created on the start page opens in edit mode (see
  // handleCreatePattern).
  useEffect(() => {
    if (!editAfterCreate || view !== "canvas") return;
    setEditAfterCreate(false);
    if (!patternEditMode) enterPatternEdit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editAfterCreate, view]);

  // State of the edited part when edit-part mode started (its JSON text and
  // the edit history), to tell whether it changed before switching parts.
  const partEditBaseline = useRef<{ file: string; text: string; edits: string } | null>(null);
  function editedPartChanged(): boolean {
    const b = partEditBaseline.current;
    if (!b) return false;
    const text = loadedParts.find((p) => p.file === b.file)?.text;
    return (text !== undefined && text !== b.text) || JSON.stringify(edits) !== b.edits;
  }

  // "✎ Edit" on another part: asks to save first if the edited part changed.
  // `piece`: the piece to select after switching (a click on the plot).
  const switchPieceRef = useRef<string | undefined>(undefined);
  const switchTabRef = useRef<"tools" | "json">("tools");
  function requestPartEdit(file: string, piece?: string, tab: "tools" | "json" = "tools") {
    // Changes already saved (e.g. with the JSON tab's button) don't ask.
    if (editActive && file !== activePartFile && anythingUnsaved && editedPartChanged()) {
      setSaveAllStatus(null);
      switchPieceRef.current = piece;
      switchTabRef.current = tab;
      setSwitchPartPrompt(file);
      return;
    }
    startPartEdit(file, piece, tab);
  }

  async function handleSwitchPartSave() {
    const target = switchPartPrompt;
    if (!target) return;
    if (!(await saveAll())) return; // stays open; the error is shown in the modal
    setSwitchPartPrompt(null);
    startPartEdit(target, switchPieceRef.current, switchTabRef.current);
  }

  // "Don't save": switch anyway; the changes stay (unsaved) in the pattern.
  function handleSwitchPartDiscard() {
    const target = switchPartPrompt;
    setSwitchPartPrompt(null);
    if (target) startPartEdit(target, switchPieceRef.current, switchTabRef.current);
  }

  // A click (not a drag) on a piece in pattern edit mode, with no tool
  // active: edit the part it belongs to (loaded file or defined part).
  function handlePlotClick(id: string) {
    if (!patternEditMode || toolBusy || pinPick) return;
    const unit = unitOfPiece(id);
    if (!unit || (editActive && unit === activePartFile)) return;
    requestPartEdit(unit, id);
  }

  // "Save & done": saves the parts with unsaved JSON and the pattern (if
  // anything is unsaved), then leaves edit mode.
  // Every "Save & done" also creates / updates the start-page thumbnail.
  async function handleSaveAndDone() {
    if (savingAll) return;
    let patternName = currentPatternName;
    if (loadedParts.length > 0 && anythingUnsaved) {
      setSaveAllStatus(null);
      const saved = await saveAll();
      if (!saved) return;
      patternName = saved;
    }
    if (patternName) await updateThumbnail(patternName);
    exitPatternEdit();
  }

  // Render the pattern (edits applied, current measurements) to a PNG and
  // store it as the pattern's thumbnail. A failure doesn't block leaving edit
  // mode; it is reported in the header status.
  async function updateThumbnail(patternName: string) {
    try {
      const png = await renderThumbnailPng(plotPieces);
      if (!png) return; // nothing drawn (no parts) → keep the old picture
      await uploadPatternImage("thumbnail", patternName, png);
    } catch (err) {
      setPatternStatus({ ok: false, msg: `Thumbnail not updated: ${(err as Error).message}` });
    }
  }

  async function uploadPatternImage(kind: "design" | "thumbnail", patternName: string, data: Blob) {
    const res = await fetch(`/api/pattern-images/${kind}/${encodeURIComponent(patternName)}`, {
      method: "PUT",
      headers: { "Content-Type": data.type || "image/png" },
      body: data,
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error((d as { error?: string }).error ?? `HTTP ${res.status}`);
    }
    refreshPatternImages();
  }

  // "Design picture" (Define pattern section): upload / remove the picture
  // shown first in the start page's carousel.
  const designInputRef = useRef<HTMLInputElement>(null);
  const [designBusy, setDesignBusy] = useState(false);
  const [designStatus, setDesignStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  async function handleDesignFile(file: File | undefined) {
    if (!file || !currentPatternName) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setDesignStatus({ ok: false, msg: "Please choose a PNG, JPEG or WebP picture." });
      return;
    }
    setDesignBusy(true);
    setDesignStatus(null);
    try {
      await uploadPatternImage("design", currentPatternName, file);
      setDesignStatus({ ok: true, msg: "Design picture saved." });
    } catch (err) {
      setDesignStatus({ ok: false, msg: `Upload failed: ${(err as Error).message}` });
    } finally {
      setDesignBusy(false);
      if (designInputRef.current) designInputRef.current.value = "";
    }
  }

  async function handleDesignRemove() {
    if (!currentPatternName || !window.confirm("Remove the design picture of this pattern?")) return;
    setDesignBusy(true);
    setDesignStatus(null);
    try {
      const res = await fetch(`/api/pattern-images/design/${encodeURIComponent(currentPatternName)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      refreshPatternImages();
    } catch (err) {
      setDesignStatus({ ok: false, msg: `Removing failed: ${(err as Error).message}` });
    } finally {
      setDesignBusy(false);
    }
  }

  // Edit-part mode for one loaded part ("Edit" in the part list). Selects the
  // part's own piece on the plot if it still exists under its file id.
  function startPartEdit(file: string, piece?: string, tab: "tools" | "json" = "tools") {
    partEditBaseline.current = {
      file,
      text: loadedParts.find((p) => p.file === file)?.text ?? "",
      edits: JSON.stringify(edits),
    };
    cancelTools();
    handleSelectPart(file);
    setPartEditing(true);
    setPartEditTab(tab);
    setHlLine("");
    setHlPoint("");
    setHlMeasure("");
    setSelectedPlotPart(
      piece && plotPieces.some((p) => p.id === piece) ? piece : plotPieces.some((p) => p.id === file) ? file : null
    );
  }

  // Leave edit-part mode (the part list stays): tools and selection are dropped.
  function stopPartEdit() {
    partEditBaseline.current = null;
    setPartEditing(false);
    // Drop the orange plot selection so the overview view stays clean.
    setSelectedPlotPart(null);
    cancelTools();
  }

  function cancelTools() {
    setCut(null);
    setRotate(null);
    setMerge(null);
    setSpecify(null);
    setLineDelete(null);
    setDrawLine(null);
    setMovePointActive(false);
    setSmooth(null);
    setNaming(null);
    setDefine(null);
    setPinPick(null);
  }

  // "Edit history": delete one edit anywhere in the history. Later edits that
  // depended on it are then skipped (shown as "no effect"). The last deletion
  // can be restored as long as nothing else changed the history.
  function handleDeleteEdit(index: number) {
    const edit = edits[index];
    if (!edit) return;
    if (toolBusy) cancelTools();
    const nextEdits = edits.filter((_, i) => i !== index);
    setEdits(nextEdits);
    setRemovedEdit({ index, edit, after: nextEdits });
    setHistoryHover(null);
    persist({ edits: nextEdits });
  }

  function handleRestoreEdit() {
    if (!removedEdit || removedEdit.after !== edits) return;
    const nextEdits = [...edits.slice(0, removedEdit.index), removedEdit.edit, ...edits.slice(removedEdit.index)];
    setEdits(nextEdits);
    setRemovedEdit(null);
    persist({ edits: nextEdits });
  }

  // Non-edit-mode: click a part name to highlight its plot lines in blue.
  // Clicking the already-highlighted part clears the highlight.
  function handleHighlightPart(filename: string) {
    setHighlightedPart((cur) => (cur === filename ? null : filename));
  }

  // Replace the active part's editor text (re-renders the plot immediately).
  function setActivePartText(text: string) {
    if (!activePartFile) return;
    const next = loadedParts.map((p) =>
      p.file === activePartFile ? { ...p, text } : p
    );
    setLoadedParts(next);
    persist({ loadedParts: next });
  }

  function handlePartTextChange(text: string) {
    if (activeDefinedEdit) setDefinedPartText(activeDefinedEdit.part, text);
    else setActivePartText(text);
  }

  // Defined part: valid JSON (an object) replaces the definition in its
  // definePart edit, so the plot follows; invalid text is only kept as typed.
  function setDefinedPartText(id: string, text: string) {
    setDefinedTexts((t) => ({ ...t, [id]: text }));
    let def: unknown;
    try {
      def = JSON.parse(text);
    } catch {
      return;
    }
    if (!def || typeof def !== "object" || Array.isArray(def)) return;
    const next = edits.map((e) =>
      e.type === "definePart" && e.part === id ? { ...e, def: def as PartDef } : e
    );
    setEdits(next);
    persist({ edits: next });
  }

  // "Customize pattern": change a user variable TEMPORARILY (an override for
  // every loaded part defining it; the part JSON stays untouched, so nothing
  // becomes unsaved). Setting the default value again drops the override.
  function handlePartVariableChange(name: string, value: number, defaultValue: number) {
    if (!Number.isFinite(value)) return;
    setCustomOverrides((o) => {
      const next = { ...o };
      if (value === defaultValue) delete next[name];
      else next[name] = value;
      return next;
    });
  }

  // Make a loaded part the one shown in the editor.
  function handleSelectPart(filename: string) {
    setActivePartFile(filename);
    persist({ activePartFile: filename });
  }

  // Load a part file from disk and add it to the plot (also selects it).
  async function handleAddPart(filename: string) {
    setAddModalOpen(false);
    if (!filename) return;
    if (loadedParts.some((p) => p.file === filename)) {
      handleSelectPart(filename);
      return;
    }
    let text: string;
    try {
      const res = await fetch(`/api/parts/${filename}`);
      const raw = await res.text();
      text = checkedPartText(raw);
    } catch (err) {
      text = `// Failed to load ${filename}: ${(err as Error).message}`;
    }
    const next = [...loadedParts, { file: filename, text, savedText: text }];
    setLoadedParts(next);
    setActivePartFile(filename);
    persist({ loadedParts: next, activePartFile: filename });
  }

  // "+ Add part" → "New part": create the part file (never overwriting one),
  // from scratch (an empty definition) or as a verbatim copy of an existing
  // part file, add it to the pattern and open it on the JSON tab.
  async function handleCreatePart(name: string, source: string | null) {
    let text = EMPTY_PART_TEXT;
    if (source) {
      const res = await fetch(`/api/parts/${encodeURIComponent(source)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`Could not read “${source}” (HTTP ${res.status})`);
      text = checkedPartText(await res.text());
    }
    const res = await fetch(`/api/parts/${encodeURIComponent(name)}?create=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: text,
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error((d as { error?: string }).error ?? `Could not create the part (HTTP ${res.status})`);
    }
    setPartFiles((f) => (f.includes(name) ? f : [...f, name].sort((a, b) => a.localeCompare(b))));
    const next = [...loadedParts, { file: name, text, savedText: text }];
    setLoadedParts(next);
    persist({ loadedParts: next });
    setAddModalOpen(false);
    // Not made active here: the switch (effect below) asks first whether to
    // save changes in the part being edited.
    // Start editing it once it is part of the rendered state.
    setEditNewPart(name);
  }

  const refreshPartInfo = useCallback(() => {
    fetch("/api/part-info", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: Record<string, PartInfo>) => setPartInfo(d))
      .catch(() => {});
  }, []);
  // Part files may be added (New part) → re-read the metadata.
  useEffect(() => {
    refreshPartInfo();
  }, [partFiles, refreshPartInfo]);

  // "Remove" on a shop card: confirms first if edits on the part would go.
  function handleShopRemove(filename: string) {
    const touched = edits.some((e) =>
      e.type === "merge" ? belongsToPart(e.partA, filename) || belongsToPart(e.partB, filename) : belongsToPart(e.part, filename)
    );
    if (touched && !window.confirm(`Remove “${partInfo[filename]?.title ?? filename}” and its edits from the pattern?`)) return;
    handleRemovePart(filename);
  }

  // Remove a part from the plot (and from the rendering logic). Its edit history
  // is dropped too, since edits reference the part by file id.
  function handleRemovePart(filename: string) {
    const next = loadedParts.filter((p) => p.file !== filename);
    const active = activePartFile === filename ? next[0]?.file ?? "" : activePartFile;
    // Drop every edit that references this part family — including derived
    // parts from cuts (file_1, file_2_1, …) and merges that involve it.
    const ofPart = (id: string) => belongsToPart(id, filename);
    const touches = (e: PatternEdit): boolean =>
      e.type === "merge" ? ofPart(e.partA) || ofPart(e.partB) : ofPart(e.part);
    const nextEdits = edits.filter((e) => !touches(e));
    if (partEditing && filename === activePartFile) stopPartEdit();
    setLoadedParts(next);
    setActivePartFile(active);
    setEdits(nextEdits);
    if (selectedPlotPart && ofPart(selectedPlotPart)) setSelectedPlotPart(null);
    if (highlightedPart && ofPart(highlightedPart)) setHighlightedPart(null);
    if (cut && ofPart(cut.part)) setCut(null);
    if (rotate && ofPart(rotate.part)) setRotate(null);
    if (merge) setMerge(null);
    if (specify?.sel && ofPart(specify.sel.pieceId)) setSpecify((s) => (s ? { ...s, sel: undefined } : s));
    if (smooth?.pieceId && ofPart(smooth.pieceId)) setSmooth({ lines: [] });
    persist({ loadedParts: next, activePartFile: active, edits: nextEdits });
  }

  // ── Plot interaction: select / move / undo ────────────────────────────────

  // Select a part on the plot. Also make it the editor's active part so the two
  // views stay in sync; clearing the plot selection leaves the editor untouched.
  function handlePlotSelect(id: string | null) {
    if (pinPick) {
      // Pin mode: a click on another part picks it as the host.
      if (id && id !== pinPick.part) commitPin(id);
      return;
    }
    setSelectedPlotPart(id);
    // In edit-part mode the edited part (JSON tab) stays put; picking pieces of
    // other parts is for the tools (merge, pin, …).
    if (id && !partEditing) {
      // A plot piece may be a derived part (e.g. "skirt_2_1"); the JSON editor
      // tracks the loaded part file it was derived from.
      const root = rootPartOf(id, loadedFiles);
      if (root) {
        setActivePartFile(root);
        persist({ activePartFile: root });
      }
    }
  }

  // ── Pin to part ────────────────────────────────────────────────────────────

  function startPin() {
    if (!editActive || toolBusy || !selectedPiece) return;
    setPinPick({ part: selectedPiece.id });
  }

  // Pin the part to the clicked host: remember where it sits relative to the
  // host's nearest outline line, so it follows the host on resizes.
  function commitPin(hostId: string) {
    if (!pinPick) return;
    const child = plotPieces.find((p) => p.id === pinPick.part);
    const host = plotPieces.find((p) => p.id === hostId);
    if (!child || !host) return;
    if ((pinGroups[hostId] ?? []).includes(child.id) && host.pinnedTo === child.id) return; // no cycles
    const { anchor, offset } = pinPlacement(child.geometry, host.geometry);
    const nextEdits: PatternEdit[] = [...edits, { type: "pin", part: child.id, host: hostId, anchor, offset }];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setPinPick(null);
    setSelectedPlotPart(child.id);
  }

  function unpinSelected() {
    if (!selectedPiece?.pinnedTo) return;
    const nextEdits: PatternEdit[] = [...edits, { type: "unpin", part: selectedPiece.id }];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
  }

  // Delete the selected piece as an undoable edit.
  function handleDeleteSelected() {
    if (!editActive || toolBusy || !selectedPiece) return;
    const nextEdits: PatternEdit[] = [...edits, { type: "delete", part: selectedPiece.id }];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setSelectedPlotPart(null);
  }

  // Del / Backspace deletes the selected piece in edit mode (not while typing
  // in a field, and not while another tool is active).
  const deleteKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  deleteKeyRef.current = (e: KeyboardEvent) => {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    const tgt = e.target as HTMLElement | null;
    if (tgt && (tgt.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tgt.tagName))) return;
    if (!editActive || toolBusy || !selectedPiece) return;
    e.preventDefault();
    handleDeleteSelected();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => deleteKeyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Commit a drag as one undoable translate edit.
  // The move is anchored to the nearest line of the nearest other part, so the
  // relative position survives resizing (dx/dy stays as the fallback).
  function handleMovePart(id: string, dx: number, dy: number) {
    if (dx === 0 && dy === 0) return;
    const group = pinGroups[id] ?? [id];
    const rel = relativeMoveAfterDrag(plotPieces.filter((p) => p.id === id || !group.includes(p.id)), id, dx, dy);
    const nextEdits: PatternEdit[] = [...edits, { type: "translate", part: id, dx, dy, ...(rel ? { rel } : {}) }];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
  }

  // ── Print to PDF ───────────────────────────────────────────────────────────

  // What gets printed mirrors the plot's display settings.
  const printOptions = useMemo(
    () => ({ showAuxLines, showPoints, showAllowance }),
    [showAuxLines, showPoints, showAllowance]
  );

  // Build the tiled 1:1 PDF of the current pattern (all pieces, edits applied)
  // and download it.
  function handleCreatePdf(settings: PrintSettings) {
    const title = titleOf(currentPatternName) || "cutavis pattern";
    const res = buildPatternPdf(plotPieces, settings, printOptions, {
      title,
      info: [
        `Parts: ${plotPieces.map((p) => (p.name ? `${p.name} (${p.id})` : p.id)).join(", ")}`,
        `Measurements: ${sizeLabel(selectedSet)} - created ${new Date().toLocaleString()}`,
      ],
    });
    if (!res) throw new Error("Nothing to print.");
    const blob = new Blob([res.bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\w.-]+/g, "_")}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setPrintSettings(settings);
    setPrintModalOpen(false);
  }

  // Undo the most recent edit in the history.
  function handleUndo() {
    if (edits.length === 0) return;
    const nextEdits = edits.slice(0, -1);
    setEdits(nextEdits);
    persist({ edits: nextEdits });
  }

  // ── Cut (split) interaction ────────────────────────────────────────────────

  function startCut() {
    if (!canCut || !selectedPlotPart) return;
    setCut({ part: selectedPlotPart, mode: "draw", marks: [] });
  }

  function setCutMode(mode: "draw" | "measure") {
    setCut((c) => (c ? { ...c, mode } : c));
  }

  // Measure mode: keep the measured end point as a temporary mark.
  function handleAddCutMark(snap: { line: string; t: number; point: Vec2 }) {
    const mark = cutAnchorFromSnap(snap);
    setCut((c) => (c ? { ...c, marks: [...c.marks, mark] } : c));
  }

  function clearCutMarks() {
    setCut((c) => (c ? { ...c, marks: [] } : c));
  }

  function abortCut() {
    setCut(null);
  }

  // Place the next cut point (already snapped onto the outline). The snap's t is
  // relative to the outline-walk direction, which isn't stable across
  // measurement changes — so re-express it along the line's definition direction
  // before storing, keeping `point` (definition-independent) for the preview.
  function cutAnchorFromSnap(snap: { line: string; t: number; point: Vec2 }) {
    const def = cutPiece ? parsePathBezier(cutPiece.geometry.paths[snap.line]) : null;
    const tDef = def ? nearestParamOnBezier(def, snap.point) : snap.t;
    return { line: snap.line, t: tDef, point: snap.point };
  }

  function handleCutPlace(snap: { line: string; t: number; point: Vec2 }) {
    const anchor = cutAnchorFromSnap(snap);
    setCut((c) => {
      if (!c) return c;
      if (!c.from) return { ...c, from: anchor };
      if (!c.to) return { ...c, to: anchor };
      return c;
    });
  }

  // Drag a placed start/end point along the outline (re-snapped by the plot).
  // The control points are chord-relative, so the curve's shape follows along.
  function handleCutMoveEnd(which: "from" | "to", snap: { line: string; t: number; point: Vec2 }) {
    const anchor = cutAnchorFromSnap(snap);
    setCut((c) => (c && c[which] ? { ...c, [which]: anchor } : c));
  }

  // Drag one of the two Bézier control points of the cut curve to an absolute
  // position; it is stored relative to the start→end chord.
  function handleCutMoveControl(which: "c1" | "c2", p: Vec2) {
    setCut((c) => {
      if (!c || !c.from || !c.to) return c;
      const current = c.bow ?? STRAIGHT_CUT_BOW;
      const bow: CutBow = { ...current, [which]: chordRelative(c.from.point, c.to.point, p) };
      return { ...c, bow: normalizeCutBow(bow) };
    });
  }

  // Commit the cut as a split edit — the part becomes two movable pieces.
  function commitCut() {
    if (!cut?.from || !cut?.to || !cutValid) return;
    const edit: PatternEdit = {
      type: "split",
      part: cut.part,
      from: { line: cut.from.line, t: cut.from.t },
      to: { line: cut.to.line, t: cut.to.t },
      bow: cut.bow,
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    setCut(null);
    setSelectedPlotPart(null);
    persist({ edits: nextEdits });
  }

  // ── Rotate interaction ─────────────────────────────────────────────────────

  function startRotate() {
    if (!canRotate || !selectedPlotPart) return;
    setRotate({ part: selectedPlotPart });
  }

  function abortRotate() {
    setRotate(null);
  }

  // Pick the rotation center on a seam. Store t along the line's definition
  // direction (measurement-stable), like the cut anchors.
  function handleRotateCenter(snap: { line: string; t: number; point: Vec2 }) {
    const def = rotatePiece ? parsePathBezier(rotatePiece.geometry.paths[snap.line]) : null;
    const tDef = def ? nearestParamOnBezier(def, snap.point) : snap.t;
    setRotate((r) => (r ? { ...r, center: { line: snap.line, t: tDef, point: snap.point } } : r));
  }

  // Commit the rotation as an edit once the drag ends.
  function handleRotateCommit(angle: number) {
    if (!rotate?.center || Math.abs(angle) < 1e-4) {
      setRotate(null);
      return;
    }
    const edit: PatternEdit = {
      type: "rotate",
      part: rotate.part,
      center: { line: rotate.center.line, t: rotate.center.t },
      angle,
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    setRotate(null);
    setSelectedPlotPart(null);
    persist({ edits: nextEdits });
  }

  // ── Merge interaction ──────────────────────────────────────────────────────

  function startMerge() {
    if (!canMerge) return;
    setMerge({});
  }

  function abortMerge() {
    setMerge(null);
  }

  // ── Smooth interaction ─────────────────────────────────────────────────────

  // ── Define-line interaction ────────────────────────────────────────────────

  function startDefine() {
    if (!canDefine) return;
    setDefine({ mode: "measure", kind: "absolute", measures: [], json: null, name: "" });
  }

  // A finished measurement becomes d_n: a fixed value (absolute), or anchors
  // on the measured lines (relative; t along each line's definition direction,
  // like cut anchors) that are re-measured on every replay.
  function handleDefineMeasured(m: DefineMeasured) {
    setDefine((d) => {
      if (!d) return d;
      const name = measureName(d.measures.length + 1);
      const piece = plotPieces.find((p) => p.id === m.pieceId);
      const anchor = (end: { line: string; point: Vec2 }) => {
        const bz = piece ? parsePathBezier(piece.geometry.paths[end.line]) : null;
        return { line: end.line, t: bz ? nearestParamOnBezier(bz, end.point) : 0 };
      };
      const measure: PartMeasure & { point: Vec2 } =
        d.kind === "absolute" || !piece
          ? { name, kind: "absolute", value: m.dist, point: m.to.point }
          : {
              name,
              kind: "relative",
              value: m.dist,
              part: m.pieceId,
              from: anchor(m.from),
              to: anchor(m.to),
              ...(m.long ? { long: true } : {}),
              point: m.to.point,
            };
      return { ...d, measures: [...d.measures, measure] };
    });
  }

  // Store the new part as one edit (measurements without their display points).
  function saveDefinedPart() {
    if (!define || !defineParsed?.def || !definePreview) return;
    const taken = new Set([
      ...plotPieces.map((p) => p.id),
      ...edits.flatMap((e) => (e.type === "definePart" ? [e.part] : [])),
    ]);
    let n = 1;
    while (taken.has(`defined_${n}`)) n++;
    const id = `defined_${n}`;
    const measures: PartMeasure[] = define.measures.map(({ point: _point, ...m }) => m as PartMeasure);
    const edit: PatternEdit = {
      type: "definePart",
      part: id,
      def: defineParsed.def,
      measures,
      at: defineAt,
      ...(define.name.trim() ? { name: define.name.trim() } : {}),
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setDefine(null);
    setSelectedPlotPart(id);
  }

  // ── Naming a piece ─────────────────────────────────────────────────────────

  function startNaming() {
    if (!selectedPiece || toolBusy || !editActive) return;
    setNaming({ part: selectedPiece.id, value: selectedPiece.name ?? "" });
  }

  // Store the name as an undoable edit (empty → remove the name). No-op if
  // unchanged.
  function commitNaming() {
    if (!naming) return;
    const current = plotPieces.find((p) => p.id === naming.part)?.name ?? "";
    const name = naming.value.trim();
    if (name !== current) {
      const nextEdits: PatternEdit[] = [...edits, { type: "rename", part: naming.part, name }];
      setEdits(nextEdits);
      persist({ edits: nextEdits });
    }
    setNaming(null);
  }

  function startSmooth() {
    if (!canSmooth) return;
    setSmooth({ lines: [] });
  }

  // Toggle a line in the selection; picking a line of another piece starts a
  // new selection on that piece.
  function handleSmoothPick(key: string) {
    const sep = key.indexOf("::");
    const pieceId = key.slice(0, sep);
    const line = key.slice(sep + 2);
    setSmooth((s) => {
      if (!s) return s;
      if (s.pieceId !== pieceId) return { pieceId, lines: [line] };
      const lines = s.lines.includes(line) ? s.lines.filter((l) => l !== line) : [...s.lines, line];
      return { pieceId: lines.length ? pieceId : undefined, lines };
    });
  }

  // Commit the smoothing as an edit. The stored lines are the full run in
  // outline order — including auto-included short lines — so the replay
  // doesn't depend on the ≤ 1 cm rule (a short line may grow with measurements).
  function commitSmooth() {
    if (!smooth?.pieceId || !smoothRun) return;
    const nextEdits: PatternEdit[] = [...edits, { type: "smooth", part: smooth.pieceId, lines: smoothRun.lines }];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setSmooth(null);
  }

  // ── Draw-line interaction ─────────────────────────────────────────────────

  // The ends are re-resolved on the CURRENT piece geometry (they are anchors),
  // so the preview stays on the lines if the plot changes meanwhile.
  const drawPiece = drawLine?.from ? plotPieces.find((p) => p.id === drawLine.from!.pieceId) ?? null : null;
  const drawPreview = useMemo(
    () =>
      drawLine?.from && drawLine.to && drawPiece
        ? drawnLineBezier(drawPiece.geometry, drawLine.from, drawLine.to, drawLine.bow ?? STRAIGHT_CUT_BOW)
        : null,
    [drawLine, drawPiece]
  );
  const drawInstruction = !drawLine
    ? ""
    : !drawLine.from
    ? `Draw line: click the start point — ${drawSnap ? "on the start or end point of a line" : "anywhere on a line"}.`
    : !drawLine.to
    ? `…and the end point (on the same part, ${drawSnap ? "a line's start or end point" : "anywhere on a line"}).`
    : "Drag the end points along the lines or the two hollow control points to curve it — then “Draw line now”.";

  function startDrawLine() {
    if (!canDrawLine) return;
    setDrawLine({});
  }

  function handleDrawPlace(hit: LineHit) {
    setDrawLine((d) => (!d ? d : !d.from ? { from: hit } : !d.to ? { ...d, to: hit } : d));
  }

  function handleDrawMoveEnd(which: "from" | "to", hit: LineHit) {
    setDrawLine((d) => (d ? { ...d, [which]: hit } : d));
  }

  // A control point moved: stored relative to the chord (like a curved cut),
  // so the curve keeps its shape when an end moves.
  function handleDrawMoveControl(which: "c1" | "c2", p: Vec2) {
    setDrawLine((d) => {
      if (!d?.from || !d.to) return d;
      const current = d.bow ?? STRAIGHT_CUT_BOW;
      const bow: CutBow = { ...current, [which]: chordRelative(d.from.point, d.to.point, p) };
      return { ...d, bow: normalizeCutBow(bow) };
    });
  }

  // Store the line as an undoable edit; stay in the tool for the next one.
  function commitDrawLine() {
    if (!drawLine?.from || !drawLine.to || !drawPiece || !drawPreview) return;
    const edit: PatternEdit = {
      type: "drawLine",
      part: drawPiece.id,
      name: nextDrawnLineName(drawPiece.geometry),
      from: { line: drawLine.from.line, t: drawLine.from.t },
      to: { line: drawLine.to.line, t: drawLine.to.t },
      ...(drawLine.bow ? { bow: drawLine.bow } : {}),
      lineType: drawLineType,
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setDrawLine({});
  }

  // ── Move-point interaction ────────────────────────────────────────────────

  // Handles on the movable points (ends of visible lines) of the edited
  // part's pieces.
  const movePointHandles = useMemo((): MovePointHandle[] => {
    if (!movePointActive || !activePartFile) return [];
    const out: MovePointHandle[] = [];
    for (const pc of plotPieces) {
      if (!belongsToPart(pc.id, activePartFile)) continue;
      for (const m of movablePoints(pc.geometry)) {
        out.push({ key: `${pc.id}::${m.at.line}::${m.at.end}`, pieceId: pc.id, at: m.at, point: m.point });
      }
    }
    return out;
  }, [movePointActive, activePartFile, plotPieces]);

  const movePointInstruction = movePointActive
    ? `Move point (${MOVE_POINT_MODES.find((m) => m.value === movePointMode)?.label}): drag a blue point of the part to its new position.`
    : "";

  // Store the move with the extents of the attached visible lines, so the
  // offset can follow them when measurements change (depending on the mode).
  function commitMovePoint(h: MovePointHandle, dx: number, dy: number) {
    const g = plotPieces.find((pc) => pc.id === h.pieceId)?.geometry;
    if (!g) return;
    const edit: PatternEdit = {
      type: "movePoint",
      part: h.pieceId,
      at: h.at,
      dx,
      dy,
      mode: movePointMode,
      ref: attachedLines(g, h.point),
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
  }

  // ── Delete-line interaction ───────────────────────────────────────────────

  function startLineDelete() {
    if (!canDeleteLine) return;
    setLineDelete({});
  }

  function handleLineDeletePick(key: string) {
    const sep = key.indexOf("::");
    setLineDelete({ sel: { pieceId: key.slice(0, sep), line: key.slice(sep + 2) } });
  }

  // Store the deletion as an undoable edit; stay in the mode for the next line.
  function commitLineDelete() {
    if (!lineDelete?.sel) return;
    const edit: PatternEdit = { type: "deleteLine", part: lineDelete.sel.pieceId, line: lineDelete.sel.line };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setLineDelete({});
  }

  // ── Specify-line interaction ───────────────────────────────────────────────

  function startSpecify() {
    if (!canSpecify) return;
    setSpecify({ lineType: DEFAULT_LINE_SPEC.lineType, marker: null });
  }

  // Pick a line; the dropdowns are prefilled with its current specification.
  function handleSpecifyPick(key: string) {
    const sep = key.indexOf("::");
    const pieceId = key.slice(0, sep);
    const line = key.slice(sep + 2);
    const g = plotPieces.find((p) => p.id === pieceId)?.geometry;
    // A marker line from the part JSON (no spec yet) shows as "marker".
    const spec =
      g?.lineSpecs?.[line] ?? (g?.lineTypes[line] === "marker" ? { ...DEFAULT_LINE_SPEC, lineType: "marker" as const } : DEFAULT_LINE_SPEC);
    setSpecify({ sel: { pieceId, line }, lineType: spec.lineType, marker: spec.marker });
  }

  // Store the chosen spec as an undoable edit; stay in the mode for the next line.
  function applySpecify() {
    if (!specify?.sel) return;
    const edit: PatternEdit = {
      type: "lineSpec",
      part: specify.sel.pieceId,
      line: specify.sel.line,
      lineType: specify.lineType,
      allowance: allowanceTypeOf(specify.lineType),
      marker: specify.marker,
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
    setSpecify({ lineType: DEFAULT_LINE_SPEC.lineType, marker: null });
  }

  // Pick a line: first click sets the selected line, second sets the merge line.
  function handleMergePick(key: string) {
    const sep = key.indexOf("::");
    const pieceId = key.slice(0, sep);
    const line = key.slice(sep + 2);
    setMerge((m) => {
      if (!m) return m;
      if (!m.sel) return { ...m, sel: { pieceId, line } };
      return { ...m, cand: { pieceId, line } };
    });
  }

  // Translate the merging part so its line best aligns with the selected line.
  function pullTogether() {
    if (!merge?.sel || !merge?.cand) return;
    const gSel = plotPieces.find((p) => p.id === merge.sel!.pieceId);
    const gCand = plotPieces.find((p) => p.id === merge.cand!.pieceId);
    if (!gSel || !gCand) return;
    const off = pullTogetherOffset(gSel.geometry, merge.sel.line, gCand.geometry, merge.cand.line);
    if (!off || (Math.abs(off.dx) < 1e-6 && Math.abs(off.dy) < 1e-6)) return;
    // Anchor exactly the two lines being aligned, so they stay together when
    // the parts are resized later.
    const rel = relativeMoveForLines(gCand.geometry, merge.cand.line, gSel, merge.sel.line, off.dx, off.dy);
    const edit: PatternEdit = {
      type: "translate",
      part: merge.cand.pieceId,
      dx: off.dx,
      dy: off.dy,
      ...(rel ? { rel } : {}),
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    persist({ edits: nextEdits });
  }

  // Commit the merge: the two parts become one combined piece.
  function mergeNow() {
    if (!merge?.sel || !merge?.cand) return;
    const edit: PatternEdit = {
      type: "merge",
      partA: merge.sel.pieceId,
      lineA: merge.sel.line,
      partB: merge.cand.pieceId,
      lineB: merge.cand.line,
    };
    const nextEdits = [...edits, edit];
    setEdits(nextEdits);
    setMerge(null);
    setSelectedPlotPart(null);
    persist({ edits: nextEdits });
  }

  function handleSetChange(setName: string) {
    const newMeasurements = { ...measurementSets[setName] };
    const newVariableSets = Object.fromEntries(measurementVariableNames.map((n) => [n, setName]));
    setSelectedSet(setName);
    setMeasurements(newMeasurements);
    setVariableSets(newVariableSets);
    persist({ selectedSet: setName, measurements: newMeasurements, variableSets: newVariableSets });
  }

  // Anything differing from the selected standard size: a value, or a
  // measurement loaded from another size (hidden measurements included).
  const anyMeasurementDiffers = measurementVariableNames.some(
    (n) =>
      (variableSets[n] ?? selectedSet) !== selectedSet ||
      (measurementSets[selectedSet]?.[n] !== undefined && measurements[n] !== measurementSets[selectedSet][n])
  );

  // "↺ Reset all": every measurement (and its per-measurement size) back to the
  // size selected in the main dropdown.
  function handleResetAllMeasurements() {
    if (!window.confirm(`Reset all measurements to the standard values of size ${sizeLabel(selectedSet)}? Your own values will be lost.`)) return;
    handleSetChange(selectedSet);
  }

  function handleSizeSystemChange(name: string) {
    setSizeSystem(name);
    persist({ sizeSystem: name });
  }

  // Startup: take the measurement tables from the CSV (the bundled sets are
  // only a fallback until it is read). The user's values are kept; variables
  // they don't have yet (a new CSV row) come from their selected set.
  function applyMeasurementTables(d: Partial<VariableTables>, storedSet?: string) {
    const sets = d.measurementSets;
    if (!sets || Object.keys(sets).length === 0) return;
    const want = storedSet ?? DEFAULT_SET;
    const sel = sets[want] ? want : Object.keys(sets)[0];
    setMeasurementSets(sets);
    if (d.measurementVariableNames) setMeasurementVariableNames(d.measurementVariableNames);
    setMeasurementDescriptions(d.measurementDescriptions ?? {});
    setSizeSystems(d.sizeSystems ?? []);
    setSelectedSet(sel);
    setMeasurements((m) => ({ ...sets[sel], ...m }));
  }

  // Tailor mode, end of the measurement list: re-read measurement_variables.csv
  // and reset every measurement to its CSV value — each from the size chosen
  // for it in its row (else the selected size). Body form etc. stay as they are.
  async function handleReimportMeasurements() {
    setReimportStatus(null);
    try {
      const res = await fetch("/api/variables", { cache: "no-store" });
      const data = (await res.json()) as VariableTables & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const sets = data.measurementSets;
      const keys = Object.keys(sets);
      if (keys.length === 0) throw new Error("No sizes found in measurement_variables.csv");

      const newSet = keys.includes(selectedSet) ? selectedSet : keys[0];
      const names = data.measurementVariableNames;
      const newVariableSets: VariableSets = Object.fromEntries(
        names.map((n) => [n, keys.includes(variableSets[n]) ? variableSets[n] : newSet])
      );
      const newMeasurements: Measurements = Object.fromEntries(
        names.map((n) => [n, sets[newVariableSets[n]][n] ?? 0])
      );

      setMeasurementSets(sets);
      setMeasurementVariableNames(names);
      setMeasurementDescriptions(data.measurementDescriptions ?? {});
      setSizeSystems(data.sizeSystems ?? []);
      setSelectedSet(newSet);
      setMeasurements(newMeasurements);
      setVariableSets(newVariableSets);
      persist({ selectedSet: newSet, measurements: newMeasurements, variableSets: newVariableSets });
      setReimportStatus({
        ok: true,
        msg: `Re-imported ${names.length} measurements (${keys.length} sizes) from measurement_variables.csv.`,
      });
    } catch (err) {
      setReimportStatus({ ok: false, msg: `Re-import failed: ${(err as Error).message}` });
    }
  }

  function handleVariableSetChange(varName: string, setName: string) {
    const newMeasurements = { ...measurements, [varName]: measurementSets[setName][varName] };
    const newVariableSets = { ...variableSets, [varName]: setName };
    setMeasurements(newMeasurements);
    setVariableSets(newVariableSets);
    persist({ measurements: newMeasurements, variableSets: newVariableSets });
  }

  // Re-read the on-disk CSVs and replace the in-app variable tables, then
  // refresh the editable measurements and dropdown options to match.
  async function handleReloadCsv() {
    setReloadStatus(null);
    try {
      const res = await fetch("/api/variables", { cache: "no-store" });
      const data = (await res.json()) as VariableTables & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);

      const setNames = Object.keys(data.measurementSets);
      if (setNames.length === 0) throw new Error("No measurement sets found in CSV");

      // Keep the current set selected if it still exists, else fall back to the first.
      const newSet = setNames.includes(selectedSet) ? selectedSet : setNames[0];
      const newMeasurements = { ...data.measurementSets[newSet] };
      const newVariableSets = Object.fromEntries(
        data.measurementVariableNames.map((n) => [n, newSet])
      );

      // Preserve each body-form choice if its option text still exists; else default to the first.
      const newBodyformSelections: Record<string, string> = {};
      for (const [name, opts] of Object.entries(data.bodyformVariables)) {
        const current = bodyformSelections[name];
        newBodyformSelections[name] = opts.some((o) => o.text === current)
          ? current
          : opts[0]?.text ?? "";
      }

      setMeasurementSets(data.measurementSets);
      setMeasurementVariableNames(data.measurementVariableNames);
      setMeasurementDescriptions(data.measurementDescriptions ?? {});
      setBodyformVariables(data.bodyformVariables);
      setCalculatedDefs(data.calculatedVariables ?? []);
      setSizeSystems(data.sizeSystems ?? []);
      setSelectedSet(newSet);
      setMeasurements(newMeasurements);
      setVariableSets(newVariableSets);
      setBodyformSelections(newBodyformSelections);
      persist({
        selectedSet: newSet,
        measurements: newMeasurements,
        variableSets: newVariableSets,
        bodyformSelections: newBodyformSelections,
      });

      setReloadStatus({
        ok: true,
        msg: `Loaded ${data.measurementVariableNames.length} measurements, ${setNames.length} set(s), ${Object.keys(data.bodyformVariables).length} body-form variable(s).`,
      });
    } catch (err) {
      setReloadStatus({ ok: false, msg: (err as Error).message });
    }
  }

  // A measurement is "custom" when it differs from the value of the standard
  // set chosen in its row (else the selected set).
  function standardValueOf(name: string): number | undefined {
    return measurementSets[variableSets[name] ?? selectedSet]?.[name];
  }
  function isCustomMeasurement(name: string): boolean {
    const std = standardValueOf(name);
    const cur = measurements[name];
    if (std === undefined || cur === undefined) return false;
    return Math.abs(cur - std) > 1e-9;
  }
  // The Measurements section lists only the measurements the open pattern
  // uses: in any loaded part's formulas or a defined part (definePart edit),
  // directly or through calculated variables. If a part's JSON doesn't parse,
  // its usage is unknown, so every measurement is listed.
  const shownMeasurementNames = useMemo(() => {
    const parts: PartDef[] = [];
    for (const lp of loadedParts) {
      try {
        parts.push(JSON.parse(lp.text) as PartDef);
      } catch {
        return measurementVariableNames;
      }
    }
    for (const e of edits) if (e.type === "definePart") parts.push(e.def);
    return usedMeasurements(parts, calculatedDefs, measurementVariableNames);
  }, [loadedParts, edits, calculatedDefs, measurementVariableNames]);
  const hiddenMeasurementCount = measurementVariableNames.length - shownMeasurementNames.length;
  // The selection, if listed; else BrU, else the first listed measurement.
  const activeMeasurement = shownMeasurementNames.includes(selectedMeasurement)
    ? selectedMeasurement
    : shownMeasurementNames.includes("BrU")
    ? "BrU"
    : shownMeasurementNames[0] ?? null;
  const measurementLabel = (name: string) => measurementDescriptions[name] || name;

  // Only the listed measurements count (a hidden custom value would mark the
  // set dropdown without anything visible to reset).
  const anyMeasurementCustom = shownMeasurementNames.some(isCustomMeasurement);

  function handleMeasurementReset(name: string) {
    handleVariableSetChange(name, variableSets[name] ?? selectedSet);
  }

  function handleMeasurementChange(name: string, value: number) {
    const newMeasurements = { ...measurements, [name]: value };
    setMeasurements(newMeasurements);
    persist({ measurements: newMeasurements });
  }

  function handleBodyformChange(varName: string, optionText: string) {
    const newSelections = { ...bodyformSelections, [varName]: optionText };
    setBodyformSelections(newSelections);
    persist({ bodyformSelections: newSelections });
  }

  function handleShowAuxLinesChange(checked: boolean) {
    setShowAuxLines(checked);
    persist({ showAuxLines: checked });
  }

  function handleShowPointsChange(checked: boolean) {
    setShowPoints(checked);
    persist({ showPoints: checked });
  }

  function handleShowAllowanceChange(checked: boolean) {
    setShowAllowance(checked);
    persist({ showAllowance: checked });
  }

  // "Save part & pattern" (JSON tab): writes every loaded part with unsaved
  // JSON (the edited one included) over its own file, then the pattern file
  // (part list + edit history), so reopening the pattern shows all changes.
  async function handleSavePartAndPattern() {
    if ((!activeLoaded && !activeDefinedEdit) || savingAll) return;
    if (!window.confirm("Part has been updated - save part and pattern?")) return;
    await saveAll();
  }

  // Writes every loaded part with unsaved JSON over its own file, then the
  // pattern file (asks for a file name if there is none). Returns the pattern
  // file name, or null if nothing was saved; failures go to `saveAllStatus`.
  async function saveAll(): Promise<string | null> {
    if (savingAll) return null;
    if (activeParseError) {
      setSaveAllStatus({ ok: false, msg: `The JSON of ${activePartFile} is invalid and can't be saved: ${activeParseError}` });
      return null;
    }
    const dirtyParts = loadedParts.filter((p) => p.text !== p.savedText);
    const broken = dirtyParts.find((p) => !isUsablePartText(p.text));
    if (broken) {
      setSaveAllStatus({ ok: false, msg: `“${broken.file}” has invalid JSON and can't be saved. Fix it first.` });
      return null;
    }

    let patternName = currentPatternName;
    if (!patternName) {
      const entered = window.prompt("This pattern has no file yet. Pattern file name (letters, digits, - and _):", "");
      if (entered == null) return null;
      patternName = entered.trim();
      if (!/^[\w-]+$/.test(patternName)) {
        setSaveAllStatus({ ok: false, msg: "Pattern name may only contain letters, digits, hyphens, and underscores." });
        return null;
      }
    }

    setSavingAll(true);
    setSaveAllStatus(null);
    try {
      for (const p of dirtyParts) {
        const res = await fetch(`/api/parts/${p.file}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: p.text,
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(`${p.file}: ${(data as { error?: string }).error ?? `HTTP ${res.status}`}`);
        }
      }
      // New / removed "part_type" or "can_be_combined_with_types" → update
      // the "Add <type>" buttons and shop cards right away (local metadata
      // from the saved text, then re-read from disk), and say so below.
      const typeNotes = dirtyParts.flatMap((p) => {
        const ch = partTypeChange(p.savedText, p.text);
        return ch ? [describePartTypeChange(p.file, ch)] : [];
      });
      if (dirtyParts.length) {
        setPartInfo((info) => {
          const n = { ...info };
          for (const p of dirtyParts) {
            try {
              n[p.file] = partInfoOf(JSON.parse(p.text));
            } catch {
              // unparsable: keep the old entry until the re-read
            }
          }
          return n;
        });
        refreshPartInfo();
      }
      const savedTexts = new Map(dirtyParts.map((p) => [p.file, p.text]));
      const next = loadedParts.map((p) =>
        savedTexts.has(p.file) ? { ...p, savedText: savedTexts.get(p.file)! } : p
      );
      setLoadedParts(next);
      persist({ loadedParts: next });
      await handleSavePattern(patternName, next);
      setSaveAllStatus({
        ok: true,
        msg:
          `Saved ${dirtyParts.length ? dirtyParts.map((p) => p.file).join(", ") + " and " : ""}pattern “${patternName}”.` +
          (typeNotes.length ? ` Part types updated — ${typeNotes.join(" · ")}.` : ""),
      });
      return patternName;
    } catch (err) {
      setSaveAllStatus({ ok: false, msg: `Save failed: ${(err as Error).message}` });
      return null;
    } finally {
      setSavingAll(false);
    }
  }

  // ── Pattern load / save ───────────────────────────────────────────────────

  // Load a saved pattern: fetch each referenced part fresh from disk and replay
  // the stored edit history. Replaces whatever is currently loaded.
  // Display title of a pattern: its `name` field, else the file name.
  const titleOf = (file: string): string => (file && (patternTitles[file] || file)) || "";

  // Which product pictures (design / thumbnail) exist, per pattern file.
  function refreshPatternImages() {
    fetch("/api/pattern-images", { cache: "no-store" })
      .then((r) => r.json())
      .then((m: Record<string, PatternImageInfo>) => setPatternImages(m))
      .catch(() => {});
  }

  function refreshPatternTitles() {
    fetch("/api/pattern-titles", { cache: "no-store" })
      .then((r) => r.json())
      .then((t: Record<string, string>) => setPatternTitles(t))
      .catch(() => {});
  }

  // ── Start page ↔ canvas page navigation ───────────────────────────────────

  const patternFromHash = (): string | null => {
    const m = window.location.hash.match(/^#\/pattern\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
  };

  // Open a pattern from its product card. Re-opening the pattern that is
  // already loaded keeps its (possibly unsaved) state; switching to another
  // pattern asks first if there are unsaved changes.
  const justOpenedRef = useRef<string | null>(null);
  async function openPattern(name: string) {
    const unsaved = patternDirty || anyPartDirty;
    if (name !== currentPatternName) {
      if (
        unsaved &&
        !window.confirm(`“${titleOf(currentPatternName) || "The current pattern"}” has unsaved changes that will be lost. Open “${titleOf(name)}” anyway?`)
      ) {
        return;
      }
      await handleLoadPattern(name);
    } else if (!unsaved) {
      // Same pattern, nothing unsaved: re-read it from disk, so the saved files
      // (not a possibly stale browser-storage copy) are what is shown.
      await handleLoadPattern(name);
    }
    // Customize-pattern values are temporary: (re)opening shows the defaults
    // (also when the open pattern is kept because of unsaved edits).
    setCustomOverrides({});
    const hash = `#/pattern/${encodeURIComponent(name)}`;
    if (window.location.hash !== hash) {
      justOpenedRef.current = name; // just loaded: the hashchange needn't load again
      window.location.hash = hash; // → hashchange → canvas
    } else setView("canvas");
  }

  function backToShop() {
    refreshPatternTitles(); // pick up hand-edited names in the pattern files
    refreshPatternImages();
    if (window.location.hash) {
      // Push a clean URL (keeps Back/Forward working) and show the start page.
      history.pushState(null, "", window.location.pathname + window.location.search);
    }
    setView("shop");
  }

  // Follow the URL hash: "#/pattern/<name>" shows that pattern's canvas page
  // (loading it if it isn't the stored one), anything else the start page.
  // The listeners below are registered once, so they call the CURRENT
  // handleLoadPattern through this ref (a mount-time copy would persist the
  // initial state — default measurements etc. — over the stored one).
  const loadPatternRef = useRef(handleLoadPattern);
  loadPatternRef.current = handleLoadPattern;
  useEffect(() => {
    const sync = () => {
      const name = patternFromHash();
      if (!name) {
        setView("shop");
        return;
      }
      // The stored state (restored on mount) may already hold this pattern.
      // Keep it only if it has unsaved changes; otherwise re-read the files, so
      // a stale stored copy never hides what was saved to disk.
      if (justOpenedRef.current === name) {
        justOpenedRef.current = null;
        setView("canvas");
        return;
      }
      justOpenedRef.current = null;
      const stored = loadState();
      const storedParts = stored.loadedParts ?? [];
      const storedClean =
        storedParts.every((p) => p.text === p.savedText) &&
        stored.savedPatternSig != null &&
        stored.savedPatternSig === patternSignature(storedParts.map((p) => p.file), stored.edits ?? []);
      if (stored.currentPatternName !== name || storedClean) void loadPatternRef.current(name);
      setView("canvas");
    };
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleLoadPattern(name: string) {
    if (!name) return;
    setCustomOverrides({}); // temporary customizations never carry over
    setDefinedTexts({});
    let pattern: { name?: string; parts?: string[]; edits?: PatternEdit[] };
    try {
      const res = await fetch(`/api/patterns/${name}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      pattern = await res.json();
    } catch (err) {
      setPatternStatus({ ok: false, msg: `Failed to load pattern "${name}": ${(err as Error).message}` });
      return;
    }
    setPatternStatus(null);
    setPatternTitles((t) => {
      const next = { ...t };
      if (typeof pattern.name === "string" && pattern.name.trim()) next[name] = pattern.name.trim();
      else delete next[name];
      return next;
    });

    const files = pattern.parts ?? [];
    const parts: LoadedPart[] = await Promise.all(
      files.map(async (file) => {
        try {
          const res = await fetch(`/api/parts/${file}`, { cache: "no-store" });
          const raw = await res.text();
          const pretty = checkedPartText(raw);
          return { file, text: pretty, savedText: pretty };
        } catch (err) {
          const msg = `// Failed to load ${file}: ${(err as Error).message}`;
          return { file, text: msg, savedText: msg };
        }
      })
    );
    // Older pattern files name cut pieces "part#A"; normalise to "part_1".
    const patternEdits = migrateEdits(pattern.edits ?? []);

    stopPartEdit(); // a new pattern starts outside edit-part mode
    setLoadedParts(parts);
    setActivePartFile(parts[0]?.file ?? "");
    setEdits(patternEdits);
    setCurrentPatternName(name);
    setSelectedPlotPart(null);
    setHighlightedPart(null);
    const sig = patternSignature(files, patternEdits);
    setSavedPatternSig(sig);
    persist({
      loadedParts: parts,
      activePartFile: parts[0]?.file ?? "",
      edits: patternEdits,
      currentPatternName: name,
      savedPatternSig: sig,
    });
  }

  // Save the current combination (loaded parts + edit history) as a pattern file.
  async function handleSavePattern(name: string, parts: LoadedPart[] = loadedParts) {
    const files = parts.map((p) => p.file);
    // Keep the pattern's title (the `name` field) — saving must not drop it.
    // Saving under a new file name carries the title over.
    const title = patternTitles[currentPatternName] ?? patternTitles[name];
    const body = buildPattern(files, edits, title);
    const res = await fetch(`/api/patterns/${name}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? "Save failed");
    }
    setPatternFiles((prev) => (prev.includes(name) ? prev : [...prev, name].sort()));
    if (title) setPatternTitles((t) => ({ ...t, [name]: title }));
    const sig = patternSignature(files, edits);
    setCurrentPatternName(name);
    setSavedPatternSig(sig);
    persist({ loadedParts: parts, currentPatternName: name, savedPatternSig: sig });
  }

  // Write a NEW pattern file (`?create=1`: the server refuses to overwrite).
  async function createPatternFile(file: string, body: PatternFile) {
    const res = await fetch(`/api/patterns/${file}?create=1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? `Save failed (HTTP ${res.status})`);
    }
    setPatternFiles((prev) => (prev.includes(file) ? prev : [...prev, file].sort()));
    setPatternTitles((t) => ({ ...t, [file]: body.name ?? file }));
  }

  // Show a pattern's canvas page without the hash sync re-loading it.
  function showPatternInUrl(file: string) {
    const hash = `#/pattern/${encodeURIComponent(file)}`;
    if (window.location.hash !== hash) {
      justOpenedRef.current = file;
      window.location.hash = hash;
    }
  }

  // "Copy pattern" (edit mode): saves the CURRENT state (parts + edit history,
  // unsaved edits included) as a new pattern file and continues editing the
  // copy. The original file keeps its last saved state. Part files are shared,
  // so unsaved part JSON stays unsaved.
  async function handleCopyPattern(displayName: string, file: string) {
    const files = loadedParts.map((p) => p.file);
    await createPatternFile(file, buildPattern(files, edits, displayName));
    // The copy starts with the original's pictures (best effort).
    if (currentPatternName) {
      for (const kind of ["design", "thumbnail"] as const) {
        if (!patternImages?.[currentPatternName]?.[kind]) continue;
        try {
          const r = await fetch(`/api/pattern-images/${kind}/${encodeURIComponent(currentPatternName)}`, { cache: "no-store" });
          if (r.ok) await uploadPatternImage(kind, file, await r.blob());
        } catch {
          /* the copy just has no picture of this kind */
        }
      }
    }
    const sig = patternSignature(files, edits);
    setCurrentPatternName(file);
    setSavedPatternSig(sig);
    persist({ currentPatternName: file, savedPatternSig: sig });
    setCopyModalOpen(false);
    showPatternInUrl(file);
  }

  // "New pattern" (start page, tailor mode): creates the file with the chosen
  // parts and no edits, opens it and enters edit mode.
  async function handleCreatePattern(displayName: string, file: string, parts: string[]) {
    if (
      (patternDirty || anyPartDirty) &&
      !window.confirm(`“${titleOf(currentPatternName) || "The current pattern"}” has unsaved changes that will be lost. Create “${displayName}” anyway?`)
    ) {
      return;
    }
    await createPatternFile(file, buildPattern(parts, [], displayName));
    setNewPatternModalOpen(false);
    await handleLoadPattern(file);
    showPatternInUrl(file);
    setView("canvas");
    // Enter edit mode only after the new pattern has rendered: this closure
    // still holds the previous pattern, which enterPatternEdit would persist.
    if (tailorMode) setEditAfterCreate(true);
  }


  // ── Render ────────────────────────────────────────────────────────────────

  // ── Start page ──
  if (view === "shop") {
    return (
      <>
        <PatternShop
          patterns={patternFiles}
          titles={patternTitles}
          currentPattern={currentPatternName}
          currentDirty={patternDirty}
          onOpen={openPattern}
          status={patternStatus && !patternStatus.ok ? patternStatus.msg : null}
          tailorSwitch={<TailorSwitch on={tailorMode} onToggle={toggleTailorMode} />}
          images={patternImages}
          onNewPattern={tailorMode ? () => setNewPatternModalOpen(true) : undefined}
        />
        {newPatternModalOpen && (
          <NewPatternModal
            title="New pattern"
            existingFiles={patternFiles}
            partFiles={partFiles}
            submitLabel="Create pattern"
            note="The pattern opens in edit mode; parts can also be added or removed there."
            onCreate={handleCreatePattern}
            onClose={() => setNewPatternModalOpen(false)}
          />
        )}
      </>
    );
  }

  // ── Canvas page ──
  return (
    <main className="app canvas-page">
      <header className="canvas-header">
        <button className="btn-secondary" onClick={backToShop} title="Back to all patterns">
          ← All patterns
        </button>
        <h1>{titleOf(currentPatternName) || "Untitled pattern"}</h1>
        <span className="checkbox-note">
          {edits.length} edit{edits.length === 1 ? "" : "s"} in history
          {currentPatternName && <> · {patternDirty ? "unsaved changes" : "saved"}</>}
        </span>
        {patternStatus && !patternStatus.ok && <span className="reload-err">{patternStatus.msg}</span>}
        <TailorSwitch on={tailorMode} onToggle={toggleTailorMode} />
      </header>

      <section className="panel left-panel">
        <Collapsible
          title="Measurements"
          open={measurementsOpen}
          onToggle={() => setMeasurementsOpen((o) => !o)}
          hint={sizeLabel(selectedSet)}
        >
                {sizeSystems.length > 1 && (
                  <div className="field size-system-field">
                    <label htmlFor="size-system">Size type</label>
                    <select
                      id="size-system"
                      className="set-select"
                      value={activeSizeSystem?.name ?? ""}
                      onChange={(e) => handleSizeSystemChange(e.target.value)}
                      title="Show the sizes in this size system"
                    >
                      {sizeSystems.map((s) => (
                        <option key={s.name} value={s.name}>{s.name}</option>
                      ))}
                    </select>
                  </div>
                )}
                <h4>Select or reset to a standard measurement set:</h4>
                <div className="set-select-row">
                  <select
                    className={`set-select${anyMeasurementCustom ? " customized" : ""}`}
                    title={anyMeasurementCustom ? "Some measurements are customized" : undefined}
                    value={selectedSet}
                    onChange={(e) => handleSetChange(e.target.value)}
                  >
                    {measurementSetNames.map((name) => (
                      <option key={name} value={name}>{sizeLabel(name)}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-secondary reset-all-btn"
                    onClick={handleResetAllMeasurements}
                    disabled={!anyMeasurementDiffers}
                    title={
                      anyMeasurementDiffers
                        ? `Reset all measurements to size ${sizeLabel(selectedSet)}`
                        : `All measurements already have the values of size ${sizeLabel(selectedSet)}`
                    }
                  >
                    ↺ Reset all
                  </button>
                </div>

                <h4>or define & save custom measurements:</h4>
                {shownMeasurementNames.length === 0 ? (
                  <p className="checkbox-note">
                    {loadedParts.length === 0
                      ? "No parts in this pattern yet, so no measurements are needed."
                      : "The parts of this pattern don't use any body measurements."}
                  </p>
                ) : hiddenMeasurementCount > 0 ? (
                  <p className="checkbox-note">
                    Showing the {shownMeasurementNames.length} measurement{shownMeasurementNames.length === 1 ? "" : "s"} this
                    pattern uses ({hiddenMeasurementCount} other{hiddenMeasurementCount === 1 ? "" : "s"} hidden).
                  </p>
                ) : null}
                {activeMeasurement && (() => {
                  const name = activeMeasurement;
                  const custom = isCustomMeasurement(name);
                  return (
                    // The used measurements as a dropdown (by description);
                    // below it the selected one's input, size and reset.
                    <div className="measurement-picker">
                      <select
                        className="set-select measurement-select"
                        value={name}
                        onChange={(e) => setSelectedMeasurement(e.target.value)}
                        aria-label="Measurement"
                        title="Choose the measurement to enter"
                      >
                        {shownMeasurementNames.map((n) => (
                          <option key={n} value={n}>
                            {measurementLabel(n)}
                            {isCustomMeasurement(n) ? " ●" : ""}
                          </option>
                        ))}
                      </select>
                      <div className="measurement-edit-row">
                        <input
                          id={`m-${name}`}
                          type="number"
                          className={custom ? "measurement-custom" : undefined}
                          value={measurements[name] ?? 0}
                          onChange={(e) => handleMeasurementChange(name, Number(e.target.value))}
                          aria-label={`${measurementLabel(name)} (cm)`}
                        />
                        <span className="measurement-unit">cm</span>
                        <select
                          className={`field-set-select${custom ? " customized" : ""}`}
                          value={variableSets[name] ?? selectedSet}
                          onChange={(e) => handleVariableSetChange(name, e.target.value)}
                          title={`Load ${measurementLabel(name)} from set`}
                        >
                          {measurementSetNames.map((setName) => (
                            <option key={setName} value={setName}>
                              {sizeLabel(setName)}
                            </option>
                          ))}
                        </select>
                        {custom && (
                          <button
                            type="button"
                            className="measurement-reset"
                            onClick={() => handleMeasurementReset(name)}
                            title={`Reset to ${standardValueOf(name)} (${sizeLabel(variableSets[name] ?? selectedSet)})`}
                          >
                            ↺ Reset
                          </button>
                        )}
                      </div>
                      {anyMeasurementCustom && (
                        <p className="checkbox-note">● = changed from its standard size value.</p>
                      )}
                    </div>
                  );
                })()}

                {tailorMode && (
                  <div className="reload-csv reimport-measurements">
                    <button
                      className="btn-secondary"
                      onClick={handleReimportMeasurements}
                      title="Re-read measurement_variables.csv and reset all measurements above to its values"
                    >
                      ↻ Re-import measurements from CSV
                    </button>
                    <p className="checkbox-note">
                      Re-reads measurement_variables.csv and resets every measurement to the CSV value of
                      the size chosen in its row (custom values are replaced).
                    </p>
                    {reimportStatus && (
                      <p className={reimportStatus.ok ? "reload-ok" : "reload-err"}>{reimportStatus.msg}</p>
                    )}
                  </div>
                )}

                <h4>optionally define your body form for an even better fit:</h4>
                {bodyformVariableNames.map((name) => (
                  <div className="field" key={name}>
                    <label htmlFor={`bf-${name}`}>{name}</label>
                    <select
                      id={`bf-${name}`}
                      className="bodyform-select"
                      value={bodyformSelections[name] ?? bodyformVariables[name][0]?.text ?? ""}
                      onChange={(e) => handleBodyformChange(name, e.target.value)}
                      title={`Select ${name}`}
                    >
                      {bodyformVariables[name].map((opt) => (
                        <option key={opt.text} value={opt.text}>{opt.text}</option>
                      ))}
                    </select>
                  </div>
                ))}



                {formulaErrors.length > 0 && (
                  <div className="errors">
                    Formula problems:
                    <ul>
                      {formulaErrors.map(([key, msg]) => (
                        <li key={key}><code>{key}</code>: {msg}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {tailorMode && (
                  <div className="reload-csv">
                    <button className="btn-secondary" onClick={handleReloadCsv}>
                      Reload from CSV files
                    </button>
                    <p className="checkbox-note">
                      Re-reads measurement_variables.csv and bodyform_variables.csv from disk and
                      updates the fields and dropdowns above.
                    </p>
                    {reloadStatus && (
                      <p className={reloadStatus.ok ? "reload-ok" : "reload-err"}>
                        {reloadStatus.msg}
                      </p>
                    )}
                  </div>
                )}
        </Collapsible>

        {tailorMode && (
          <Collapsible title="Display" open={displayOpen} onToggle={() => setDisplayOpen((o) => !o)}>
                <div className="display-settings">

                  <h2>Lines</h2>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={showAuxLines}
                      onChange={(e) => handleShowAuxLinesChange(e.target.checked)}
                    />
                    Show aux lines
                  </label>

                  <h2>Points</h2>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={showPoints}
                      onChange={(e) => handleShowPointsChange(e.target.checked)}
                    />
                    Show points
                    <span className="checkbox-note">(marker points are always visible)</span>
                  </label>

                  <h2>Seam allowance</h2>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={showAllowance}
                      onChange={(e) => handleShowAllowanceChange(e.target.checked)}
                    />
                    Show seam allowance
                    <span className="checkbox-note">
                      (on the plot and in the PDF; seam 10 mm, mini-allowance-hem 7 mm, maxi-allowance-hem 4 cm, fold none — set per line with “Specify line”)
                    </span>
                  </label>
                </div>
          </Collapsible>
        )}

        {tailorMode && (
          <Collapsible
            title="Edit history"
            open={historyOpen}
            onToggle={() => setHistoryOpen((o) => !o)}
            hint={`${edits.length} edit${edits.length === 1 ? "" : "s"}${
              editApplied.some((a) => !a) ? `, ${editApplied.filter((a) => !a).length} without effect` : ""
            }`}
          >
            {removedEdit && removedEdit.after === edits && (
              <div className="history-restore">
                <span>
                  Deleted #{removedEdit.index + 1}: {describeEdit(removedEdit.edit, historyLabel).text}
                </span>
                <button className="btn-secondary btn-small" onClick={handleRestoreEdit}>
                  ↶ Restore
                </button>
              </div>
            )}
            {edits.length === 0 ? (
              <p className="subtitle">No edits yet.</p>
            ) : (
              <ol className="edit-history" onMouseLeave={() => setHistoryHover(null)}>
                {edits.map((e, i) => {
                  const d = describeEdit(e, historyLabel);
                  const skipped = editApplied[i] === false;
                  return (
                    <li
                      key={i}
                      className={`edit-history-row${skipped ? " skipped" : ""}${historyHover === i ? " hover" : ""}`}
                      onMouseEnter={() => setHistoryHover(i)}
                      title={skipped ? "This edit currently has no effect (its part or line is missing, e.g. after deleting an earlier edit or a measurement change)" : undefined}
                    >
                      <span className="edit-history-num">{i + 1}</span>
                      <span className="edit-history-icon" aria-hidden>{d.icon}</span>
                      <span className="edit-history-text">
                        {d.text}
                        {skipped && <span className="edit-history-skip"> — no effect</span>}
                      </span>
                      <button
                        className="edit-history-delete"
                        onClick={() => handleDeleteEdit(i)}
                        title="Delete this edit (later edits that build on it may then have no effect)"
                        aria-label={`Delete edit ${i + 1}: ${d.text}`}
                      >
                        ✕
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="checkbox-note">
              Hover an edit to highlight its part. Deleting one keeps the edits after it; those that
              built on it show “no effect”.{!patternEditMode && " Save via “✎ Edit pattern” → “✓ Save & done”."}
            </p>
          </Collapsible>
        )}

        {/* Customize pattern: for everyone (not part of tailor mode). */}
        <Collapsible
          title="Customize pattern"
          open={customizeOpen}
          onToggle={() => setCustomizeOpen((o) => !o)}
          hint={customVars.length > 0 ? `${customVars.length} value${customVars.length === 1 ? "" : "s"}` : undefined}
        >
          {customVars.length === 0 ? (
            <p className="subtitle">This pattern has no customizable values.</p>
          ) : (
            <div className="customize-section">
              {customVars.map(([name, spec]) => {
                const outside = clampToSpec(spec, spec.value) !== spec.value;
                const range =
                  spec.min !== undefined && spec.max !== undefined
                    ? `${spec.min} – ${spec.max}`
                    : spec.min !== undefined
                    ? `≥ ${spec.min}`
                    : spec.max !== undefined
                    ? `≤ ${spec.max}`
                    : null;
                return (
                <div className={`field customize-field${outside ? " out-of-range" : ""}`} key={name}>
                  <label
                    htmlFor={`psv-${name}`}
                    className={spec.descriptor ? "customize-desc" : undefined}
                    title={tailorMode ? `Variable: ${name}` : undefined}
                  >
                    {spec.descriptor ?? name}
                    {tailorMode && varPartCounts[name] > 1 && (
                      <span
                        className="shared-var-badge"
                        title={`Shared by ${varPartCounts[name]} loaded parts — editing updates all of them`}
                      >
                        shared ×{varPartCounts[name]}
                      </span>
                    )}
                  </label>
                  <span className="customize-input">
                    <input
                      id={`psv-${name}`}
                      type="number"
                      value={spec.value}
                      min={spec.min}
                      max={spec.max}
                      className={spec.value !== spec.defaultValue ? "measurement-custom" : undefined}
                      title={spec.value !== spec.defaultValue ? `Changed for now — the pattern's value is ${spec.defaultValue}` : undefined}
                      onChange={(e) => handlePartVariableChange(name, Number(e.target.value), spec.defaultValue)}
                      // Typing may pass through values outside the range; on
                      // leaving the field the value is put back into it.
                      onBlur={() => {
                        const c = clampToSpec(spec, spec.value);
                        if (c !== spec.value) handlePartVariableChange(name, c, spec.defaultValue);
                      }}
                      aria-describedby={range ? `psv-range-${name}` : undefined}
                    />
                  </span>
                </div>
                );
              })}
              <p className="checkbox-note">
                Changes here are temporary: they are not saved, and reopening the pattern restores its values.
              </p>
              {anyCustomOverride && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setCustomOverrides({})}
                  title="Back to the values of the pattern definition"
                >
                  ↺ Reset to pattern values
                </button>
              )}
            </div>
          )}
        </Collapsible>

        {patternEditMode && (
          <Collapsible
            title="Define pattern"
            open={defineSectionOpen}
            onToggle={() => setDefineSectionOpen((o) => !o)}
            hint={`${loadedParts.length} part${loadedParts.length === 1 ? "" : "s"}`}
          >
            <div className="pattern-tab edit-part-wrap">
              <h4>Parts in this pattern:</h4>
              {editUnits.length === 0 ? (
                <p className="subtitle">No parts loaded. Add a part to start editing.</p>
              ) : (
                <ul className="part-edit-list">
                  {editUnits.map((file) => {
                    const lp = loadedParts.find((x) => x.file === file);
                    const p = { file };
                    const dirty = lp ? lp.text !== lp.savedText : false;
                    const editing = editActive && p.file === activePartFile;
                    const derived = derivedPartsByFile[p.file] ?? [];
                    return (
                      <li key={p.file} className={editing ? "editing" : ""}>
                        <div className="part-edit-row">
                          <span className="part-edit-name" title={lp ? p.file : `${p.file} — created with “Define part”`}>
                            {p.file}
                            {!lp && <span className="defined-part-tag"> defined</span>}
                            {dirty && <span className="part-dirty" title="Unsaved JSON changes"> ●</span>}
                          </span>
                          <button
                            className={`btn-small ${editing ? "btn-primary" : "btn-secondary"}`}
                            onClick={() => !editing && requestPartEdit(p.file)}
                            disabled={editing || savingAll}
                            title={editing ? `${p.file} is being edited` : `Edit ${p.file} (edit tools and JSON)`}
                          >
                            {editing ? "✎ Editing" : "✎ Edit"}
                          </button>
                          <button
                            className="loaded-part-remove"
                            onClick={() => handleRemovePart(p.file)}
                            title={`Remove ${p.file} and all its edits from the pattern (not undoable)`}
                            aria-label={`Remove ${p.file}`}
                          >
                            ✕
                          </button>
                        </div>
                        {editing && derived.length > 0 && (
                          <div className="field">
                            <label>Derived parts (click to select)</label>
                            <ul className="pattern-part-list">
                              {derived.map((id) => (
                                <li key={id}>
                                  <button
                                    className={`pattern-part-name${id === selectedPlotPart ? " highlighted" : ""}`}
                                    onClick={() => handlePlotSelect(id === selectedPlotPart ? null : id)}
                                    title="Select this part on the plot (move, rotate, cut, merge)"
                                  >
                                    {id}
                                    {pieceNames[id] && <span className="piece-display-name"> — {pieceNames[id]}</span>}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <button
                className="btn-add-part"
                onClick={() => setAddModalOpen(true)}
                title="Add a part to the pattern"
              >
                + Add part
              </button>

              <hr className="edit-divider" />

              <p className="checkbox-note">
                {edits.length} edit{edits.length === 1 ? "" : "s"} in history
                {currentPatternName && (
                  <>
                    {" · "}
                    {patternDirty ? "unsaved changes" : `saved as “${currentPatternName}”`}
                  </>
                )}
              </p>

              <div className="edit-part-actions">
                <button
                  className="btn-secondary"
                  onClick={() => setCopyModalOpen(true)}
                  disabled={savingAll}
                  title="Save this pattern (with its edits) under a new name and continue editing the copy"
                >
                  ⧉ Copy pattern
                </button>
              </div>

              <div className="design-picture">
                <h4>Design picture</h4>
                {!currentPatternName ? (
                  <p className="checkbox-note">Save the pattern first to add a design picture.</p>
                ) : (
                  <>
                    {patternImages?.[currentPatternName]?.design ? (
                      <img
                        className="design-picture-preview"
                        src={`/api/pattern-images/design/${encodeURIComponent(currentPatternName)}?v=${patternImages[currentPatternName].design}`}
                        alt="Design picture"
                      />
                    ) : (
                      <p className="checkbox-note">
                        None yet — the start page shows only the pattern preview.
                      </p>
                    )}
                    <input
                      ref={designInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      hidden
                      onChange={(e) => handleDesignFile(e.target.files?.[0])}
                    />
                    <div className="edit-part-actions">
                      <button
                        className="btn-secondary"
                        onClick={() => designInputRef.current?.click()}
                        disabled={designBusy}
                        title="Upload the picture shown first on the start page (PNG, JPEG or WebP)"
                      >
                        {designBusy ? "Uploading…" : patternImages?.[currentPatternName]?.design ? "🖼 Replace picture" : "🖼 Upload picture"}
                      </button>
                      {patternImages?.[currentPatternName]?.design && (
                        <button className="btn-secondary btn-danger" onClick={handleDesignRemove} disabled={designBusy}>
                          Remove
                        </button>
                      )}
                    </div>
                    {designStatus && (
                      <p className={designStatus.ok ? "checkbox-note" : "reload-err"}>{designStatus.msg}</p>
                    )}
                  </>
                )}
              </div>

              {/* Saving happens with "Save & done" (edit column), which also
                  leaves edit mode, or "Save part & pattern" in the JSON tab. */}
              {saveAllStatus && !saveAllStatus.ok && !switchPartPrompt && (
                <p className="reload-err">{saveAllStatus.msg}</p>
              )}

              {patternStatus && !patternStatus.ok && <p className="reload-err">{patternStatus.msg}</p>}
            </div>
          </Collapsible>
        )}

        {printModalOpen && (
          <PrintModal
            pieces={plotPieces}
            options={printOptions}
            initial={printSettings}
            onCreate={handleCreatePdf}
            onClose={() => setPrintModalOpen(false)}
          />
        )}

        {addModalOpen && (
          <AddPartModal
            availableFiles={partFiles.filter(
              (f) => !loadedParts.some((p) => p.file === f)
            )}
            allFiles={partFiles}
            defaultCopySource={loadedFiles.includes(activePartFile) ? activePartFile : undefined}
            onAdd={handleAddPart}
            onCreate={handleCreatePart}
            onClose={() => setAddModalOpen(false)}
          />
        )}

        {copyModalOpen && (
          <NewPatternModal
            title="Copy pattern"
            initialName={`${titleOf(currentPatternName) || "Pattern"} (copy)`}
            existingFiles={patternFiles}
            submitLabel="Copy"
            note={
              <>
                The copy gets this pattern&apos;s parts and edit history
                {patternDirty || !currentPatternName ? " (including unsaved edits)" : ""}, and you continue editing the copy.
                {currentPatternName && <> “{titleOf(currentPatternName)}” keeps its last saved state.</>}
                {anyPartDirty && <> Part files are shared: unsaved part JSON stays unsaved.</>}
              </>
            }
            onCreate={(name, file) => handleCopyPattern(name, file)}
            onClose={() => setCopyModalOpen(false)}
          />
        )}

        {switchPartPrompt && (
          <ConfirmSaveModal
            title="Save changes in part and pattern?"
            message={
              <>
                <strong>{activePartFile}</strong> has changes. Save them before editing{" "}
                <strong>{switchPartPrompt}</strong>? “Don&apos;t save” keeps them unsaved in the pattern.
              </>
            }
            saving={savingAll}
            error={saveAllStatus && !saveAllStatus.ok ? saveAllStatus.msg : null}
            onSave={handleSwitchPartSave}
            onDiscard={handleSwitchPartDiscard}
            onCancel={() => setSwitchPartPrompt(null)}
          />
        )}
      </section>

      <section className="panel plot-panel">
        {/* While "Measurements" is open: the figure of the selected measurement. */}
        {measurementsOpen && activeMeasurement && (
          <aside className="figurine-panel" aria-label="How to measure">
            <h3 className="figurine-title">{measurementLabel(activeMeasurement)}</h3>
            <div className="figurine-frame">
              {missingFigures[activeMeasurement] ? (
                <p className="figurine-missing">No figure for this measurement yet.</p>
              ) : (
                <img
                  key={activeMeasurement}
                  src={`/api/figurines/${encodeURIComponent(activeMeasurement)}`}
                  alt={`How to measure: ${measurementLabel(activeMeasurement)}`}
                  onError={() => setMissingFigures((m) => ({ ...m, [activeMeasurement]: true }))}
                />
              )}
            </div>
            <p className="figurine-value">
              {Math.round((measurements[activeMeasurement] ?? 0) * 10) / 10} cm
            </p>
          </aside>
        )}
        <div className="plot-main">
          <div className="plot-toolbar">
            <span className="plot-toolbar-info">
              {cut
                ? cutInstruction
                : rotate
                ? rotateInstruction
                : merge
                ? mergeInstruction
                : specify
                ? specifyInstruction
                : lineDelete
                ? lineDeleteInstruction
                : drawLine
                ? drawInstruction
                : movePointActive
                ? movePointInstruction
                : smooth
                ? smoothInstruction
                : define
                ? defineInstruction
                : naming
                ? `Name for ${naming.part} (shown on the plot and in the PDF; leave empty to remove):`
                : pinPick
                ? `Pin ${pieceLabel(plotPieces.find((p) => p.id === pinPick.part) ?? { id: pinPick.part })}: click the part it shall be pinned to.`
                : selectedPiece
                ? `Selected: ${pieceLabel(selectedPiece)}${selectedPiece.name ? ` (${selectedPiece.id})` : ""}${
                    selectedPiece.pinnedTo
                      ? ` — pinned to ${pieceLabel(plotPieces.find((p) => p.id === selectedPiece.pinnedTo) ?? { id: selectedPiece.pinnedTo })}, moves with it`
                      : ""
                  } — drag on the plot to move it`
                : editActive
                ? "Click a part on the plot to select it"
                : patternEditMode
                ? "Click “Edit” next to a part under “Define pattern” to edit it"
                : tailorMode
                ? "Click “Edit pattern” to modify the pattern"
                : ""}
            </span>
            <button
              className="btn-secondary"
              onClick={() => setPrintModalOpen(true)}
              disabled={plotPieces.length === 0}
              title={plotPieces.length === 0 ? "Load parts first" : "Print the pattern at 100 % scale to a PDF"}
            >
              🖨 Print to PDF
            </button>
          </div>
          <PartTypeShop
            types={shopTypes}
            partInfo={partInfo}
            loadedFiles={loadedFiles}
            matchValues={matchValues}
            matchPoints={matchPoints}
            variables={variableValues}
            blocked={blockedParts}
            onAdd={handleAddPart}
            onRemove={handleShopRemove}
            onRefresh={refreshPartInfo}
          />
          {define && (
            <div className={`define-panel${define.mode === "formula" ? " formula" : ""}`}>
              <div className="define-measures">
                <div className="define-measures-head">
                  <strong>Measurements</strong>
                  {define.measures.length > 0 && (
                    <button
                      className="btn-secondary btn-small"
                      onClick={() => setDefine((d) => (d ? { ...d, measures: d.measures.slice(0, -1) } : d))}
                      title="Remove the last measurement"
                    >
                      ↶ Remove {define.measures[define.measures.length - 1].name}
                    </button>
                  )}
                </div>
                {define.measures.length === 0 ? (
                  <p className="subtitle">None yet — the template uses 10 cm × 3 cm.</p>
                ) : (
                  <ul>
                    {define.measures.map((m) => (
                      <li key={m.name}>
                        <code>{m.name}</code> = {(defineValues[m.name] ?? m.value).toFixed(2)} cm{" "}
                        <span className="define-kind">
                          {m.kind === "absolute"
                            ? "absolute"
                            : `relative · ${pieceLabel(plotPieces.find((p) => p.id === m.part) ?? { id: m.part })}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              {define.mode === "formula" && (
                <div className="define-editor">
                  <div className="define-editor-row">
                    <label className="specify-field">
                      Name
                      <input
                        className="piece-name-input"
                        type="text"
                        value={define.name}
                        placeholder="e.g. Waistband"
                        maxLength={80}
                        onChange={(e) => setDefine((d) => (d ? { ...d, name: e.target.value } : d))}
                      />
                    </label>
                    <button
                      className="btn-secondary btn-small"
                      onClick={() => setDefine((d) => (d ? { ...d, json: null } : d))}
                      disabled={define.json == null}
                      title="Replace the text by the rectangle template (uses d_1 / d_2)"
                    >
                      Reset to template
                    </button>
                    <button
                      className="btn-primary"
                      onClick={saveDefinedPart}
                      disabled={!definePreview}
                      title={definePreview ? "Add this part to the pattern (undoable)" : "Fix the definition first"}
                    >
                      Save part
                    </button>
                  </div>
                  <textarea
                    className="define-json"
                    spellCheck={false}
                    value={defineText}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDefine((d) => (d ? { ...d, json: v } : d));
                    }}
                  />
                  {defineParsed?.error && <div className="modal-error">{defineParsed.error}</div>}
                  {!defineParsed?.error && !definePreview && (
                    <div className="modal-error">The definition produces no drawable geometry.</div>
                  )}
                  {defineEvalErrors.length > 0 && (
                    <div className="modal-error">
                      {defineEvalErrors.slice(0, 4).map(([k, v]) => (
                        <div key={k}>{k}: {v}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="plot-body">
            {/* "Edit pattern" toggle above the collapsible edit-tools bar (tailor mode only). */}
            {tailorMode && (
              <div
                className={`edit-column${
                  !patternEditMode
                    ? " idle"
                    : editBarCollapsed
                    ? " collapsed"
                    : editActive && partEditTab === "json"
                    ? " json"
                    : ""
                }`}
              >
                <button
                  className={`edit-toggle${patternEditMode ? " active" : ""}`}
                  onClick={patternEditMode ? handleSaveAndDone : enterPatternEdit}
                  disabled={savingAll}
                  title={
                    !patternEditMode
                      ? "Edit the parts and edits of this pattern"
                      : anythingUnsaved && loadedParts.length > 0
                        ? "Save the edited part(s) and the pattern, then leave edit mode"
                        : "Nothing unsaved — leave edit mode"
                  }
                  aria-label={patternEditMode ? "Save & done" : "Edit pattern"}
                >
                  <span aria-hidden>{patternEditMode ? "✓" : "✎"}</span>
                  {!(patternEditMode && editBarCollapsed) && (
                    <span className="edit-toggle-label">
                      {patternEditMode ? (savingAll ? "Saving…" : "Save & done") : "Edit pattern"}
                    </span>
                  )}
                </button>
                {patternEditMode && !editActive && !editBarCollapsed && (
                  <p className="edit-hint">
                    Add a part under “Define pattern” to use the edit tools and the JSON editor.
                  </p>
                )}
                {editActive && (
                  <aside className={`edit-bar${editBarCollapsed ? " collapsed" : ""}`} aria-label="Edit part">
                    <button
                      className="edit-bar-toggle"
                      onClick={toggleEditBar}
                      title={editBarCollapsed ? "Expand the edit panel" : "Collapse the edit panel"}
                      aria-expanded={!editBarCollapsed}
                    >
                      {editBarCollapsed ? "»" : `« ${activePartFile}`}
                    </button>
                    {/* Tabs: edit tools or the part's JSON, one visible at a time. */}
                    <div className="edit-tabs" role="tablist">
                      <button
                        role="tab"
                        aria-selected={partEditTab === "tools"}
                        className={`edit-tab${partEditTab === "tools" ? " active" : ""}`}
                        onClick={() => selectPartEditTab("tools")}
                        title="Edit tools: cut, rotate, merge, …"
                        aria-label="Edit tools"
                      >
                        <span aria-hidden>🛠</span>
                        {!editBarCollapsed && <span className="edit-tool-label"> Tools</span>}
                      </button>
                      <button
                        role="tab"
                        aria-selected={partEditTab === "json"}
                        className={`edit-tab${partEditTab === "json" ? " active" : ""}`}
                        onClick={() => selectPartEditTab("json")}
                        disabled={toolBusy}
                        title={toolBusy ? "Finish or cancel the active tool first" : `Edit the JSON definition of ${activePartFile}`}
                        aria-label="JSON"
                      >
                        <span aria-hidden>{"{ }"}</span>
                        {!editBarCollapsed && <span className="edit-tool-label"> JSON</span>}
                        {isDirty && <span className="part-dirty" title="Unsaved JSON changes">●</span>}
                      </button>
                    </div>
                    {/* Highlight one defined line / point of the edited part
                        on the plot (both tabs). */}
                    {!editBarCollapsed && (
                      <div className="edit-highlight">
                        <label>
                          <span>Highlight line</span>
                          <select
                            value={hlLineValid}
                            onChange={(e) => setHlLine(e.target.value)}
                            className={hlLineValid ? "active" : undefined}
                          >
                            <option value="">— none —</option>
                            {highlightOptions.lines.map((o) => (
                              <option key={o.name} value={o.name}>
                                {o.name}{o.shown ? "" : " (not drawn)"}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          <span>Highlight point</span>
                          <select
                            value={hlPointValid}
                            onChange={(e) => setHlPoint(e.target.value)}
                            className={hlPointValid ? "active" : undefined}
                          >
                            <option value="">— none —</option>
                            {highlightOptions.points.map((o) => (
                              <option key={o.name} value={o.name}>
                                {o.name}{o.shown ? "" : " (not drawn)"}
                              </option>
                            ))}
                          </select>
                        </label>
                        {/* Defined part: its measurements d_n; the chosen one's
                            outline stretch is highlighted on the plot. */}
                        {definedMeasures.length > 0 && (
                          <>
                            <label>
                              <span>Measurement</span>
                              <select
                                value={hlMeasureInfo ? hlMeasure : ""}
                                onChange={(e) => setHlMeasure(e.target.value)}
                                className={hlMeasureInfo ? "active" : undefined}
                                title="Show where a measurement of this part was taken"
                              >
                                <option value="">— none —</option>
                                {definedMeasures.map((m) => (
                                  <option key={m.name} value={m.name}>
                                    {m.name} = {m.value.toFixed(1)} cm
                                    {m.kind === "absolute" ? " (fixed value)" : ` · along ${m.piece}`}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {hlMeasureInfo && (
                              <p className="checkbox-note measure-note">
                                {hlMeasureInfo.kind === "absolute"
                                  ? `${hlMeasureInfo.name} is a fixed value (${hlMeasureInfo.value.toFixed(1)} cm), not measured along a part.`
                                  : !hlMeasureInfo.section
                                  ? `The part ${hlMeasureInfo.piece} it was measured on can't be found any more; the stored value is used.`
                                  : hlMeasureInfo.historical
                                  ? `Measured along ${hlMeasureInfo.piece}, which was changed later — shown as it was when this part was defined.`
                                  : `Measured along the outline of ${hlMeasureInfo.piece} (highlighted in purple).`}
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                    {partEditTab === "json" ? (
                      !editBarCollapsed && (
                        <div className="edit-json">
                          <textarea
                            className={`json-editor${activeParseError ? " invalid" : ""}`}
                            value={activeText}
                            spellCheck={false}
                            onChange={(e) => handlePartTextChange(e.target.value)}
                            aria-label={`JSON definition of ${activePartFile}`}
                          />
                          {activeParseError && (
                            <div className="errors">
                              Invalid JSON: <code>{activeParseError}</code>
                            </div>
                          )}
                          <button
                            className="btn-primary"
                            onClick={handleSavePartAndPattern}
                            disabled={!anythingUnsaved || savingAll || !!activeParseError}
                            title={
                              activeParseError
                                ? "Fix the JSON first"
                                : anythingUnsaved
                                  ? "Save the edited part(s) and the pattern"
                                  : "No unsaved changes"
                            }
                          >
                            {savingAll ? "Saving…" : "Save part & pattern"}
                          </button>
                          {saveAllStatus && (
                            <div className={saveAllStatus.ok ? "checkbox-note" : "reload-err"}>{saveAllStatus.msg}</div>
                          )}
                        </div>
                      )
                    ) : (
                    <>
                    {editTools.map((t) => (
                      <button
                        key={t.key}
                        className={`edit-tool${t.active ? " active" : ""}${t.danger ? " danger" : ""}`}
                        onClick={t.onClick}
                        disabled={!t.enabled && !t.active}
                        title={`${t.label}: ${t.title}`}
                      aria-label={t.label}
                      >
                        <span className="edit-tool-icon" aria-hidden>{t.icon}</span>
                        {!editBarCollapsed && <span className="edit-tool-label">{t.label}</span>}
                      </button>
                    ))}
                    <div className="edit-bar-sep" />
                    <button
                      className="edit-tool"
                      onClick={handleUndo}
                      disabled={edits.length === 0}
                      title={edits.length === 0 ? "Nothing to undo" : "Undo last edit"}
                    >
                      <span className="edit-tool-icon" aria-hidden>↶</span>
                      {!editBarCollapsed && <span className="edit-tool-label">Undo</span>}
                    </button>
                    {/* Controls of the active tool, stacked vertically. */}
                    {!editBarCollapsed && toolBusy && (
                      <div className="edit-options">
                        {define && (
                          <>
                            <span className="cut-mode-switch" role="group" aria-label="Define-line sub-mode">
                              <button
                                className={define.mode === "measure" ? "active" : ""}
                                onClick={() => setDefine((d) => (d ? { ...d, mode: "measure" } : d))}
                                title="Measure distances along outlines (d_1, d_2, …)"
                              >
                                📏 Measure
                              </button>
                              <button
                                className={define.mode === "formula" ? "active" : ""}
                                onClick={() => setDefine((d) => (d ? { ...d, mode: "formula" } : d))}
                                title="Define the new part by a JSON formula"
                              >
                                ƒ Define part by formula
                              </button>
                            </span>
                            {define.mode === "measure" && (
                              <span className="cut-mode-switch" role="group" aria-label="Measure kind">
                                <button
                                  className={define.kind === "absolute" ? "active" : ""}
                                  onClick={() => setDefine((d) => (d ? { ...d, kind: "absolute" } : d))}
                                  title="Store the measured length as a fixed number"
                                >
                                  Absolute
                                </button>
                                <button
                                  className={define.kind === "relative" ? "active" : ""}
                                  onClick={() => setDefine((d) => (d ? { ...d, kind: "relative" } : d))}
                                  title="Store the measured points' positions (t) on their lines — the length follows when measurements change"
                                >
                                  Relative
                                </button>
                              </span>
                            )}
                            <button className="btn-secondary" onClick={() => setDefine(null)} title="Leave without adding a part">
                              Abort
                            </button>
                          </>
                        )}
                        {pinPick && (
                          <button className="btn-secondary" onClick={() => setPinPick(null)} title="Cancel pinning">
                            Abort pinning
                          </button>
                        )}
                        {naming && (
                          <>
                            <input
                              className="piece-name-input"
                              type="text"
                              autoFocus
                              value={naming.value}
                              placeholder={naming.part}
                              maxLength={80}
                              onChange={(e) => setNaming((n) => (n ? { ...n, value: e.target.value } : n))}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") commitNaming();
                                else if (e.key === "Escape") setNaming(null);
                              }}
                            />
                            <button className="btn-primary" onClick={commitNaming} title="Save the name (Enter)">
                              Save name
                            </button>
                            <button className="btn-secondary" onClick={() => setNaming(null)} title="Cancel (Esc)">
                              Cancel
                            </button>
                          </>
                        )}
                        {smooth && (
                          <>
                            <button
                              className="btn-primary"
                              onClick={commitSmooth}
                              disabled={!smoothCurve}
                              title={smoothCurve ? "Replace the selected lines by the previewed curve" : "Select ≥ 2 consecutive lines first"}
                            >
                              Smooth now
                            </button>
                            <button className="btn-secondary" onClick={() => setSmooth(null)} title="Cancel smoothing">
                              Abort smoothing
                            </button>
                          </>
                        )}
                        {movePointActive && (
                          <>
                            <label className="specify-field" title="How the offset follows the attached lines when measurements change">
                              <span>Mode</span>
                              <select value={movePointMode} onChange={(e) => setMovePointMode(e.target.value as MovePointMode)}>
                                {MOVE_POINT_MODES.map((m) => (
                                  <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                              </select>
                            </label>
                            <p className="checkbox-note move-point-help">
                              {movePointMode === "absolute"
                                ? "The offset stays the same when measurements change."
                                : movePointMode === "relative"
                                ? "Both offsets grow / shrink like the attached lines (the larger change counts)."
                                : movePointMode === "relativeX"
                                ? "The horizontal offset grows / shrinks with the lines' width; the vertical one stays."
                                : "The vertical offset grows / shrinks with the lines' height; the horizontal one stays."}
                            </p>
                            <button className="btn-secondary" onClick={() => setMovePointActive(false)} title="Leave the move-point tool">
                              Done
                            </button>
                          </>
                        )}
                        {drawLine && (
                          <>
                            <label className="checkbox-row" title="Snap the ends to the start / end points of lines; off = any point on a line">
                              <input
                                type="checkbox"
                                checked={drawSnap}
                                onChange={(e) => setDrawSnap(e.target.checked)}
                              />
                              Snap to line ends
                            </label>
                            <label className="specify-field">
                              <span>Line type</span>
                              <select value={drawLineType} onChange={(e) => setDrawLineType(e.target.value as DrawnLineType)}>
                                <option value="seam">seam</option>
                                <option value="hem">hem</option>
                                <option value="aux">aux</option>
                                <option value="marker">marker (dotted)</option>
                              </select>
                            </label>
                            {drawLine.from && drawLine.to && drawLine.bow && (
                              <button
                                className="btn-secondary"
                                onClick={() => setDrawLine((d) => (d ? { ...d, bow: undefined } : d))}
                                title="Make the line straight again"
                              >
                                Straighten
                              </button>
                            )}
                            {drawLine.from && (
                              <button
                                className="btn-secondary"
                                onClick={() => setDrawLine({})}
                                title="Discard the placed points and start again"
                              >
                                Start over
                              </button>
                            )}
                            {drawLine.from && drawLine.to && (
                              <button
                                className="btn-primary"
                                onClick={commitDrawLine}
                                disabled={!drawPreview}
                                title="Add this line to the part (undoable with ↶ Undo)"
                              >
                                ✏ Draw line now
                              </button>
                            )}
                            <button className="btn-secondary" onClick={() => setDrawLine(null)} title="Leave the draw-line tool">
                              Done
                            </button>
                          </>
                        )}
                        {lineDelete && (
                          <>
                            {lineDelete.sel && (
                              <button
                                className="btn-primary"
                                onClick={commitLineDelete}
                                title="Delete the picked line (undoable with ↶ Undo)"
                              >
                                ⌫ Delete line
                              </button>
                            )}
                            <button className="btn-secondary" onClick={() => setLineDelete(null)} title="Leave line deletion">
                              Done
                            </button>
                          </>
                        )}
                        {specify && (
                          <>
                            {specify.sel && (
                              <>
                                <label className="specify-field">
                                  Line type
                                  <select
                                    value={specify.lineType}
                                    onChange={(e) =>
                                      setSpecify((s) => (s ? { ...s, lineType: e.target.value as LineType } : s))
                                    }
                                  >
                                    {LINE_TYPES.map((lt) => (
                                      <option key={lt} value={lt}>
                                        {lt === "marker" ? "marker (dotted, no outline)" : `${lt} (allowance: ${formatAllowance(allowanceTypeOf(lt))})`}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className="specify-field">
                                  Allowance type
                                  <span className="specify-derived" title="Follows from the line type">
                                    {allowanceTypeOf(specify.lineType)}
                                  </span>
                                </label>
                                <label className="specify-field">
                                  Merge marker
                                  <select
                                    value={specify.marker ?? ""}
                                    onChange={(e) =>
                                      setSpecify((s) =>
                                        s ? { ...s, marker: e.target.value === "" ? null : (e.target.value as MergeMarker) } : s
                                      )
                                    }
                                  >
                                    <option value="">— none —</option>
                                    {MERGE_MARKERS.map((m) => (
                                      <option key={m} value={m}>{m}</option>
                                    ))}
                                  </select>
                                </label>
                                <button className="btn-primary" onClick={applySpecify} title="Store this line specification">
                                  Apply
                                </button>
                              </>
                            )}
                            <button className="btn-secondary" onClick={() => setSpecify(null)} title="Leave line specification">
                              Done
                            </button>
                          </>
                        )}
                        {merge && (
                          <>
                            {merge.sel && merge.cand && (
                              <>
                                <button className="btn-secondary" onClick={pullTogether} title="Move the parts together to align the lines">
                                  Pull together
                                </button>
                                <button className="btn-primary" onClick={mergeNow} title="Merge the two parts into one">
                                  Merge now
                                </button>
                              </>
                            )}
                            <button className="btn-secondary" onClick={abortMerge} title="Cancel the merge">
                              Abort merge
                            </button>
                          </>
                        )}
                        {cut && (
                          <>
                            <span className="cut-mode-switch" role="group" aria-label="Cut sub-mode">
                              <button
                                className={cut.mode === "draw" ? "active" : ""}
                                onClick={() => setCutMode("draw")}
                                title="Draw the cut line (start/end snap to marks)"
                              >
                                ✂ Cut line
                              </button>
                              <button
                                className={cut.mode === "measure" ? "active" : ""}
                                onClick={() => setCutMode("measure")}
                                title="Measure distances along the outline and mark points"
                              >
                                📏 Measure
                              </button>
                            </span>
                            {cut.marks.length > 0 && (
                              <button
                                className="btn-secondary"
                                onClick={clearCutMarks}
                                title="Remove all temporary marks"
                              >
                                Clear marks ({cut.marks.length})
                              </button>
                            )}
                            <button
                              className="btn-primary"
                              onClick={commitCut}
                              disabled={!cutValid}
                              title={cutValid ? "Split the part in two" : "Place two points that divide the part"}
                            >
                              Cut now
                            </button>
                            <button className="btn-secondary" onClick={abortCut} title="Cancel this cut">
                              Abort cutting
                            </button>
                          </>
                        )}
                        {rotate && (
                          <button className="btn-secondary" onClick={abortRotate} title="Cancel this rotation">
                            Abort rotate
                          </button>
                        )}
                        {merge && (
                          <span className="merge-config" title="Merge tolerances: max angle and max length difference">
                            <label>
                              ≤
                              <input
                                type="number" min={0} max={90} value={mergeAngle}
                                onChange={(e) => setMergeAngle(Number(e.target.value))}
                              />
                              °
                            </label>
                            <label>
                              ±
                              <input
                                type="number" min={0} max={100} value={mergeLenPct}
                                onChange={(e) => setMergeLenPct(Number(e.target.value))}
                              />
                              %
                            </label>
                          </span>
                        )}
                      </div>
                    )}
                    </>
                    )}
                  </aside>
                )}
              </div>
            )}
            <div className="canvas-wrap">
              {loadedParts.length === 0 ? (
                <div className="subtitle">Add a part to see the pattern.</div>
              ) : plotParts.length > 0 ? (
                <PatternSvg
                  parts={plotParts}
                  showAuxLines={showAuxLines}
                  showPoints={showPoints}
                  selectedPart={selectedPlotPart}
                  highlightedPart={historyHoverPart ?? highlightedPart}
                  editMode={editActive}
                  activePart={activePartFile}
                  measureHighlight={measureHighlight}
                  highlight={
                    editActive && activePartFile && (hlLineValid || hlPointValid)
                      ? { part: activePartFile, line: hlLineValid || null, point: hlPointValid || null }
                      : null
                  }
                  onSelectPart={handlePlotSelect}
                  onClickPart={handlePlotClick}
                  hoverSelect={patternEditMode && !toolBusy && pinPick == null}
                  onMovePart={handleMovePart}
                  cut={
                    cut
                      ? {
                          loop: cutLoop,
                          phase: cutPhase,
                          from: cut.from?.point ?? null,
                          to: cut.to?.point ?? null,
                          preview: cutPreview,
                          controls: cutControls,
                          mode: cut.mode,
                          marks: cut.marks.map((m) => m.point),
                          onAddMark: handleAddCutMark,
                          onPlace: handleCutPlace,
                          onMoveEnd: handleCutMoveEnd,
                          onMoveControl: handleCutMoveControl,
                        }
                      : null
                  }
                  rotate={
                    rotate
                      ? {
                          loop: rotateLoop,
                          partId: rotate.part,
                          center: rotate.center?.point ?? null,
                          onPickCenter: handleRotateCenter,
                          onCommit: handleRotateCommit,
                        }
                      : null
                  }
                  merge={
                    merge
                      ? { segments: mergeOverlaySegs, onPick: handleMergePick }
                      : specify
                      ? { segments: specifyOverlaySegs, onPick: handleSpecifyPick }
                      : lineDelete
                      ? { segments: lineDeleteOverlaySegs, onPick: handleLineDeletePick }
                      : smooth
                      ? { segments: smoothOverlaySegs, onPick: handleSmoothPick }
                      : null
                  }
                  movePoint={
                    movePointActive
                      ? {
                          handles: movePointHandles,
                          geometryOf: (id: string) => plotPieces.find((pc) => pc.id === id)?.geometry,
                          onCommit: commitMovePoint,
                        }
                      : null
                  }
                  drawLine={
                    drawLine
                      ? {
                          pieces: plotPieces,
                          snap: drawSnap,
                          includeAux: showAuxLines,
                          from: drawLine.from ?? null,
                          to: drawLine.to ?? null,
                          preview: drawPreview,
                          onPlace: handleDrawPlace,
                          onMoveEnd: handleDrawMoveEnd,
                          onMoveControl: handleDrawMoveControl,
                        }
                      : null
                  }
                  allowances={allowanceByPiece}
                  groups={pinGroups}
                  pickOnly={pinPick != null}
                  define={
                    define
                      ? {
                          mode: define.mode,
                          loops: defineLoops,
                          marks: define.measures.map((m) => ({ name: m.name, point: m.point })),
                          nextName: nextMeasureName,
                          onMeasured: handleDefineMeasured,
                          preview: definePreview,
                        }
                      : null
                  }
                />
              ) : (
                <div className="subtitle">Fix the part JSON to see the pattern.</div>
              )}
            </div>
          </div>
        </div>
        {tailorMode && loadedParts.length > 0 && <InspectorPanel geometry={merged} />}
      </section>
    </main>
  );
}
