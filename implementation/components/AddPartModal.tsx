"use client";

// "+ Add part" (pattern edit mode): add an EXISTING part file to the pattern,
// or create a NEW part file — from scratch (an empty part definition) or as a
// copy of an existing part file — named from the start.

import { useEffect, useRef, useState } from "react";

interface Props {
  /** Part files that can still be added (already-loaded ones are excluded). */
  availableFiles: string[];
  /** All part files (copy sources; a new name must not be one of them). */
  allFiles: string[];
  /** Preselected copy source (e.g. the part being edited). */
  defaultCopySource?: string;
  onAdd: (filename: string) => void;
  /** Create a new part file; `source` = part to copy, null = from scratch.
   *  Throws with a message on failure (shown in the modal). */
  onCreate: (name: string, source: string | null) => Promise<void>;
  onClose: () => void;
}

export function AddPartModal({ availableFiles, allFiles, defaultCopySource, onAdd, onCreate, onClose }: Props) {
  const [mode, setMode] = useState<"existing" | "new">(availableFiles.length > 0 ? "existing" : "new");
  const [selected, setSelected] = useState(availableFiles[0] ?? "");
  const [name, setName] = useState("");
  const [origin, setOrigin] = useState<"scratch" | "copy">("scratch");
  const [source, setSource] = useState(
    defaultCopySource && allFiles.includes(defaultCopySource) ? defaultCopySource : allFiles[0] ?? ""
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === "new") nameRef.current?.focus();
  }, [mode]);

  // Close on Escape
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const hasFiles = availableFiles.length > 0;
  const trimmed = name.trim();
  const nameProblem = !trimmed
    ? "Please enter a name for the new part."
    : !/^[\w-]+$/.test(trimmed)
    ? "The name may only contain letters, digits, hyphens and underscores (it is the file name)."
    : allFiles.some((f) => f.toLowerCase() === trimmed.toLowerCase())
    ? `A part “${trimmed}” already exists.`
    : origin === "copy" && !source
    ? "Choose the part to copy."
    : null;

  async function create() {
    if (saving) return;
    if (nameProblem) {
      setError(nameProblem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate(trimmed, origin === "copy" ? source : null);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={saving ? undefined : onClose}>
      <div className="modal add-part-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">Add a part</h3>

        <div className="add-part-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={mode === "existing"}
            className={`add-part-tab${mode === "existing" ? " active" : ""}`}
            onClick={() => { setMode("existing"); setError(null); }}
          >
            Existing part
          </button>
          <button
            role="tab"
            aria-selected={mode === "new"}
            className={`add-part-tab${mode === "new" ? " active" : ""}`}
            onClick={() => { setMode("new"); setError(null); }}
          >
            New part
          </button>
        </div>

        {mode === "existing" ? (
          hasFiles ? (
            <select className="set-select" value={selected} onChange={(e) => setSelected(e.target.value)}>
              {availableFiles.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          ) : (
            <p className="subtitle">All available part files are already in this pattern.</p>
          )
        ) : (
          <>
            <label className="new-pattern-field">
              <span>Name of the new part</span>
              <input
                ref={nameRef}
                className="new-pattern-input mono"
                type="text"
                value={name}
                placeholder="e.g. skirt_waistband"
                onChange={(e) => { setName(e.target.value); setError(null); }}
                onKeyDown={(e) => e.key === "Enter" && create()}
              />
            </label>
            <div className="modal-options">
              <label className="radio-row">
                <input type="radio" name="part-origin" checked={origin === "scratch"} onChange={() => setOrigin("scratch")} />
                From scratch (empty definition)
              </label>
              <label className="radio-row">
                <input
                  type="radio"
                  name="part-origin"
                  checked={origin === "copy"}
                  onChange={() => setOrigin("copy")}
                  disabled={allFiles.length === 0}
                />
                From a copy of an existing part
              </label>
              {origin === "copy" && (
                <select className="set-select add-part-source" value={source} onChange={(e) => setSource(e.target.value)}>
                  {allFiles.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              )}
            </div>
            <p className="checkbox-note">
              The part file is created now and opens in the JSON editor.
            </p>
          </>
        )}

        {error && <div className="modal-error">{error}</div>}

        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          {mode === "existing" ? (
            <button className="btn-primary" onClick={() => onAdd(selected)} disabled={!hasFiles || !selected}>
              Add
            </button>
          ) : (
            <button className="btn-primary" onClick={create} disabled={saving || !!nameProblem}>
              {saving ? "Creating…" : "Create part"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
