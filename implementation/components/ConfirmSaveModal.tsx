"use client";

import { useEffect } from "react";

interface Props {
  /** Heading, e.g. "Save changes in part and pattern?" */
  title: string;
  /** Optional explanation under the heading. */
  message?: React.ReactNode;
  saving?: boolean;
  error?: string | null;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  saveLabel?: string;
  discardLabel?: string;
}

// Three-way confirm: Save / Don't save / Cancel. Esc = Cancel; Save has the
// focus, so Enter saves.
export function ConfirmSaveModal({
  title,
  message,
  saving = false,
  error,
  onSave,
  onDiscard,
  onCancel,
  saveLabel = "Save",
  discardLabel = "Don't save",
}: Props) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!saving && e.key === "Escape") onCancel();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onCancel]);

  return (
    <div className="modal-overlay" onClick={saving ? undefined : onCancel}>
      <div
        className="modal confirm-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="confirm-modal-head">
          <span className="confirm-modal-icon" aria-hidden>💾</span>
          <h3 className="modal-title" id="confirm-modal-title">{title}</h3>
        </div>
        {message && <div className="confirm-modal-message">{message}</div>}
        {error && <div className="modal-error">{error}</div>}
        <div className="modal-actions">
          <button className="btn-secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
          <button className="btn-secondary" onClick={onDiscard} disabled={saving}>
            {discardLabel}
          </button>
          <button className="btn-primary" onClick={onSave} disabled={saving} autoFocus>
            {saving ? "Saving…" : saveLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
