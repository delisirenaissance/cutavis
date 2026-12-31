"use client";

// Modal for creating a pattern file: "Copy pattern" (edit mode) and
// "New pattern" (start page, tailor mode). The user enters the display name;
// the file name is derived from it (editable). With `partFiles` set, the parts
// to include are picked with checkboxes.

import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  title: string;
  /** Prefilled display name. */
  initialName?: string;
  /** Existing pattern file names (a new file name must not be one of them). */
  existingFiles: string[];
  /** When set, the parts to include are chosen from these part files. */
  partFiles?: string[];
  /** Extra explanation shown under the fields. */
  note?: React.ReactNode;
  submitLabel?: string;
  onCreate: (displayName: string, file: string, parts: string[]) => Promise<void>;
  onClose: () => void;
}

/** Display name → file name (letters, digits, - and _ only). */
export function fileNameFor(displayName: string): string {
  return displayName
    .trim()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

export function NewPatternModal({
  title,
  initialName = "",
  existingFiles,
  partFiles,
  note,
  submitLabel = "Create",
  onCreate,
  onClose,
}: Props) {
  const [name, setName] = useState(initialName);
  // null = file name follows the display name (made unique automatically).
  const [fileEdit, setFileEdit] = useState<string | null>(null);
  const [parts, setParts] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const taken = useMemo(() => new Set(existingFiles.map((f) => f.toLowerCase())), [existingFiles]);
  const autoFile = useMemo(() => {
    const base = fileNameFor(name);
    if (!base) return "";
    let f = base;
    for (let n = 2; taken.has(f.toLowerCase()); n++) f = `${base}_${n}`;
    return f;
  }, [name, taken]);
  const file = fileEdit ?? autoFile;

  const problem = !name.trim()
    ? "Please enter a name."
    : !file
    ? "Please enter a file name."
    : !/^[\w-]+$/.test(file)
    ? "The file name may only contain letters, digits, hyphens and underscores."
    : taken.has(file.toLowerCase())
    ? `A pattern file “${file}” already exists.`
    : null;

  async function submit() {
    if (saving) return;
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onCreate(name.trim(), file, partFiles ? partFiles.filter((p) => parts.includes(p)) : []);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  const togglePart = (p: string) =>
    setParts((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));

  return (
    <div className="modal-overlay" onClick={saving ? undefined : onClose}>
      <div
        className="modal new-pattern-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-pattern-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="modal-title" id="new-pattern-title">{title}</h3>

        <label className="new-pattern-field">
          <span>Pattern name</span>
          <input
            ref={nameRef}
            className="new-pattern-input"
            type="text"
            value={name}
            placeholder="e.g. Summer dress"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        </label>

        <label className="new-pattern-field">
          <span>File name</span>
          <div className="new-pattern-file">
            <input
              className="new-pattern-input mono"
              type="text"
              value={file}
              placeholder="file_name"
              onChange={(e) => {
                setFileEdit(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && submit()}
            />
            <span className="new-pattern-ext">.json</span>
          </div>
        </label>

        {partFiles && (
          <div className="new-pattern-field">
            <span>
              Parts ({parts.length} of {partFiles.length} selected)
            </span>
            {partFiles.length === 0 ? (
              <p className="subtitle">No part files found in patternpartdefinitions/.</p>
            ) : (
              <ul className="new-pattern-parts">
                {partFiles.map((p) => (
                  <li key={p}>
                    <label className="checkbox-row">
                      <input type="checkbox" checked={parts.includes(p)} onChange={() => togglePart(p)} />
                      {p}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {note && <div className="confirm-modal-message">{note}</div>}
        {error && <div className="modal-error">{error}</div>}

        <div className="modal-actions">
          <button className="btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn-primary" onClick={submit} disabled={saving || !!problem}>
            {saving ? "Saving…" : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
