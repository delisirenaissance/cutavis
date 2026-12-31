"use client";

// "Add collar" etc. above the plot. Every part type that a loaded part can be
// combined with ("can_be_combined_with_types") gets a button, if any part file
// has that "part_type". The button opens a horizontally scrollable row of
// product cards, one per part file of that type. A card can be added only if
// the loaded parts define all of its "used_match_variables" (lib/matchVariables.ts).

import { useEffect, useMemo, useState } from "react";
import { collectVariables, evaluatePart } from "@/lib/geometry";
import { buildThumbnailSvg } from "@/lib/thumbnail";
import { userVarValues } from "@/lib/userVars";
import { usedMatchPointsOf, usedMatchVariablesOf, type PartInfo } from "@/lib/matchVariables";
import type { Measurements, PartDef } from "@/lib/types";

interface Props {
  /** Types offered (combinable with a loaded part and present in some file). */
  types: string[];
  partInfo: Record<string, PartInfo>;
  loadedFiles: string[];
  /** Match variables defined by the loaded parts (name → value). */
  matchValues: Measurements;
  /** Match points defined by the loaded parts (name → position). */
  matchPoints: Record<string, { x: number; y: number }>;
  /** Formula scope (measurements, body form, calculated variables). */
  variables: Measurements;
  /** Loaded parts that are not drawn: match variables / points missing, or
   *  a circular match dependency (`error`). */
  blocked: { file: string; missing: string[]; message: string; error: boolean }[];
  onAdd: (file: string) => void;
  onRemove: (file: string) => void;
  /** Re-read the part metadata (on opening a shop). */
  onRefresh: () => void;
}

const typeLabel = (t: string) => t.replace(/[_-]+/g, " ");

export function PartTypeShop({
  types, partInfo, loadedFiles, matchValues, matchPoints, variables, blocked, onAdd, onRemove, onRefresh,
}: Props) {
  const [openType, setOpenType] = useState<string | null>(null);
  // Raw text of candidate part files (for the previews), fetched on demand.
  const [texts, setTexts] = useState<Record<string, string | null>>({});

  // New metadata (e.g. after a part was saved) → re-fetch the texts, so the
  // previews show the saved definitions.
  useEffect(() => {
    setTexts({});
  }, [partInfo]);

  const open = openType && types.includes(openType) ? openType : null;
  const candidates = useMemo(
    () =>
      open
        ? Object.keys(partInfo)
            .filter((f) => partInfo[f].partTypes.includes(open))
            .sort((a, b) => (partInfo[a].title ?? a).localeCompare(partInfo[b].title ?? b))
        : [],
    [open, partInfo]
  );

  useEffect(() => {
    for (const f of candidates) {
      if (f in texts) continue;
      setTexts((t) => ({ ...t, [f]: null }));
      fetch(`/api/parts/${encodeURIComponent(f)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.text() : Promise.reject()))
        .then((txt) => setTexts((t) => ({ ...t, [f]: txt })))
        .catch(() => {});
    }
  }, [candidates, texts]);

  // Previews with the current measurements and match values.
  const previews = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const f of candidates) {
      const txt = texts[f];
      out[f] = null;
      if (!txt) continue;
      try {
        const part = JSON.parse(txt) as PartDef;
        const used = usedMatchVariablesOf(part);
        if (used.some((v) => !(v in matchValues))) continue;
        if (usedMatchPointsOf(part).some((v) => !(v in matchPoints))) continue;
        const s: Measurements = {
          ...variables,
          ...Object.fromEntries(used.map((v) => [v, matchValues[v]])),
          ...userVarValues(part),
        };
        for (const v of collectVariables(part)) if (!(v in s)) s[v] = 0;
        const g = evaluatePart(part, s, matchPoints);
        // Only aux lines (a part still being defined) → draw those instead.
        const svg =
          buildThumbnailSvg([{ id: f, geometry: g }]) ??
          buildThumbnailSvg([
            { id: f, geometry: { ...g, lineTypes: Object.fromEntries(Object.keys(g.paths).map((k) => [k, "seam"])) } },
          ]);
        if (svg) out[f] = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      } catch {
        // no preview
      }
    }
    return out;
  }, [candidates, texts, variables, matchValues, matchPoints]);

  // Which part files define a match variable (for the "needs …" hint).
  const definers = (v: string) =>
    Object.keys(partInfo)
      .filter((f) => partInfo[f].definedMatchVariables.includes(v) || (partInfo[f].definedMatchPoints ?? []).includes(v))
      .map((f) => partInfo[f].title ?? f);

  if (!types.length && !blocked.length) return null;

  return (
    <div className="part-type-shop">
      {types.length > 0 && (
        <div className="part-type-buttons">
          {types.map((t) => (
            <button
              key={t}
              className={`btn-secondary btn-small${open === t ? " active" : ""}`}
              aria-expanded={open === t}
              onClick={() => {
                if (open === t) setOpenType(null);
                else {
                  setOpenType(t);
                  onRefresh();
                }
              }}
            >
              ＋ Add {typeLabel(t)}
            </button>
          ))}
        </div>
      )}
      {blocked.map((b) => (
        <p key={b.file} className={`part-type-blocked${b.error ? " error" : ""}`}>
          {b.error ? "Error: " : ""}“{partInfo[b.file]?.title ?? b.file}” is not drawn: {b.message}.
        </p>
      ))}
      {open && (
        <div className="part-type-row" role="list" aria-label={`Parts of type ${typeLabel(open)}`}>
          {candidates.length === 0 && <p className="part-type-empty">No parts of type “{typeLabel(open)}”.</p>}
          {candidates.map((f) => {
            const info = partInfo[f];
            const loaded = loadedFiles.includes(f);
            const missing = [
              ...info.usedMatchVariables.filter((v) => !(v in matchValues)),
              ...(info.usedMatchPoints ?? []).filter((v) => !(v in matchPoints)),
            ];
            const selectable = !loaded && missing.length === 0 && !info.error;
            const preview = previews[f];
            const title = info.title ?? f;
            return (
              <div
                key={f}
                role="listitem"
                className={`part-type-card${loaded ? " loaded" : ""}${!loaded && !selectable ? " blocked" : ""}`}
              >
                <button
                  className="part-type-pick"
                  disabled={!selectable}
                  onClick={() => onAdd(f)}
                  title={
                    loaded
                      ? "Already in the pattern"
                      : selectable
                      ? `Add “${title}” to the pattern`
                      : info.error
                      ? `The part file has an error: ${info.error}`
                      : `Needs ${missing.join(", ")}`
                  }
                >
                  <span className="part-type-preview">
                    {preview ? <img src={preview} alt="" /> : <span className="part-type-nopreview">{missing.length ? "?" : texts[f] ? "–" : "…"}</span>}
                  </span>
                  <span className="part-type-name">{title}</span>
                  {title !== f && <span className="part-type-file">{f}</span>}
                  {loaded ? (
                    <span className="part-type-state ok">✓ In pattern</span>
                  ) : missing.length ? (
                    <span className="part-type-state">
                      Needs {missing.map((v) => {
                        const d = definers(v);
                        return d.length ? `${v} (from ${d.join(" / ")})` : v;
                      }).join(", ")}
                    </span>
                  ) : info.error ? (
                    <span className="part-type-state">File error</span>
                  ) : (
                    <span className="part-type-state add">＋ Add</span>
                  )}
                </button>
                {loaded && (
                  <button className="btn-secondary btn-small part-type-remove" onClick={() => onRemove(f)}>
                    Remove
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
