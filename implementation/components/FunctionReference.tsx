"use client";

// Tailor mode: the "f:…" functions for part JSON, right of the plot. Hover /
// focus shows instructions + an example; a click copies the example.

import { useState } from "react";
import { GEO_FUNCTION_DOCS } from "@/lib/geoFunctionDocs";

export function FunctionReference() {
  const [open, setOpen] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(name: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(name);
      window.setTimeout(() => setCopied((c) => (c === name ? null : c)), 1500);
    } catch {
      // clipboard not available — the tooltip still shows the example
    }
  }

  if (!open) {
    return (
      <aside className="fn-ref collapsed">
        <button
          className="fn-ref-toggle"
          onClick={() => setOpen(true)}
          title="Show the f:… functions for part definitions"
          aria-label="Show the f:… functions for part definitions"
        >
          ƒ
        </button>
      </aside>
    );
  }

  return (
    <aside className="fn-ref" aria-label="Functions for part definitions">
      <div className="fn-ref-head">
        <h3>Functions</h3>
        <button className="fn-ref-toggle" onClick={() => setOpen(false)} title="Hide" aria-label="Hide the function list">
          ›
        </button>
      </div>
      <p className="fn-ref-hint">
        For points: <code>{`"x&y": "f:…"`}</code>. Hover for help, click to copy an example.
      </p>
      <ul className="fn-ref-list">
        {GEO_FUNCTION_DOCS.map((f) => (
          <li key={f.name} className="fn-ref-item">
            <button className="fn-ref-name" onClick={() => copy(f.name, f.example)} aria-describedby={`fn-tip-${f.name}`}>
              <code>f:{f.name}</code>
              <span className="fn-ref-summary">{copied === f.name ? "✓ Example copied" : f.summary}</span>
            </button>
            <div className="fn-ref-tip" role="tooltip" id={`fn-tip-${f.name}`}>
              <code className="fn-ref-sig">{f.signature}</code>
              {f.details.map((d, i) => (
                <p key={i}>{d}</p>
              ))}
              {f.aliases && <p className="fn-ref-alias">Also accepted: {f.aliases.join(", ")}</p>}
              <div className="fn-ref-example-label">Example</div>
              <pre className="fn-ref-example">{f.example}</pre>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}
