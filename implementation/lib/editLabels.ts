// Human-readable one-liners for the edit-history list (tailor mode).

import type { PatternEdit } from "./edits";
import { MOVE_POINT_MODES } from "./movePoint";

const cm = (n: number) => `${Math.round(n * 10) / 10}`;
const anchor = (a: { line: string; t: number }) => `${a.line} @ ${Math.round(a.t * 100)}%`;

export interface EditLabel {
  icon: string;
  text: string;
}

/** `label(id)` turns a piece id into what the user sees (name or id). */
export function describeEdit(e: PatternEdit, label: (id: string) => string = (id) => id): EditLabel {
  switch (e.type) {
    case "translate":
      return {
        icon: "✥",
        text: `Move ${label(e.part)} by ${cm(e.dx)}, ${cm(e.dy)} cm${e.rel ? ` (next to ${label(e.rel.other)})` : ""}`,
      };
    case "split":
      return { icon: "✂", text: `Cut ${label(e.part)} from ${anchor(e.from)} to ${anchor(e.to)}${e.bow ? " (curved)" : ""}` };
    case "rotate":
      return { icon: "⟳", text: `Rotate ${label(e.part)} by ${Math.round((e.angle * 180) / Math.PI * 10) / 10}° about ${anchor(e.center)}` };
    case "merge":
      return { icon: "⧉", text: `Merge ${label(e.partA)} (${e.lineA}) with ${label(e.partB)} (${e.lineB})` };
    case "lineSpec":
      return {
        icon: "✎",
        text: `Line ${e.line} of ${label(e.part)}: ${e.lineType ?? e.allowance}${e.marker ? `, marker ${e.marker}` : ""}`,
      };
    case "smooth":
      return { icon: "〰", text: `Smooth ${label(e.part)}: ${e.lines.join(", ")}` };
    case "rename":
      return { icon: "🏷", text: e.name.trim() ? `Name ${e.part} “${e.name.trim()}”` : `Remove the name of ${e.part}` };
    case "definePart":
      return { icon: "▭", text: `Define part ${e.name?.trim() ? `“${e.name.trim()}” (${e.part})` : e.part}` };
    case "delete":
      return { icon: "🗑", text: `Delete part ${label(e.part)}` };
    case "deleteLine":
      return { icon: "⌫", text: `Delete line ${e.line} of ${label(e.part)}` };
    case "drawLine":
      return { icon: "✏", text: `Draw line ${e.name} on ${label(e.part)} (${e.lineType})` };
    case "movePoint": {
      const mode = MOVE_POINT_MODES.find((m) => m.value === e.mode)?.label ?? e.mode;
      return {
        icon: "✥",
        text: `Move point (${e.at.end ? "end" : "start"} of ${e.at.line}) of ${label(e.part)} by ${cm(e.dx)}, ${cm(e.dy)} cm, ${mode}`,
      };
    }
    case "pin":
      return { icon: "📌", text: `Pin ${label(e.part)} to ${label(e.host)}` };
    case "unpin":
      return { icon: "📌", text: `Unpin ${label(e.part)}` };
    default:
      return { icon: "•", text: (e as { type: string }).type };
  }
}

/** The piece ids an edit works on (for highlighting on hover). */
export function editParts(e: PatternEdit): string[] {
  if (e.type === "merge") return [e.partA, e.partB];
  if (e.type === "pin") return [e.part, e.host];
  return [e.part];
}
