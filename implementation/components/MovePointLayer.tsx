"use client";

// Plot overlay for the "Move point" tool: a handle on every movable point
// (start / end points of visible lines). Dragging one shows the moved lines
// live; releasing commits the move (a click without moving does nothing).

import { useEffect, useRef, useState } from "react";
import type { GeometryResult } from "@/lib/geometry";
import type { Vec2 } from "@/lib/split";
import { moveGeometryPoint } from "@/lib/movePoint";

export interface MovePointHandle {
  key: string;
  pieceId: string;
  at: { line: string; end: 0 | 1 };
  point: Vec2;
}

export interface MovePointOverlay {
  handles: MovePointHandle[];
  /** Current geometry per piece id (for the live preview). */
  geometryOf: (pieceId: string) => GeometryResult | undefined;
  onCommit: (handle: MovePointHandle, dx: number, dy: number) => void;
}

export function MovePointLayer({
  overlay,
  unit,
  toGeom,
}: {
  overlay: MovePointOverlay;
  unit: number;
  toGeom: (clientX: number, clientY: number) => Vec2;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ h: MovePointHandle; start: Vec2; d: Vec2; moved: boolean } | null>(null);
  const live = useRef(drag);
  live.current = drag;

  useEffect(() => {
    if (!drag) return;
    const move = (e: MouseEvent) => {
      const cur = live.current;
      if (!cur) return;
      const g = toGeom(e.clientX, e.clientY);
      const d = { x: g.x - cur.start.x, y: g.y - cur.start.y };
      setDrag({ ...cur, d, moved: cur.moved || Math.hypot(d.x, d.y) > unit * 0.5 });
    };
    const up = () => {
      const cur = live.current;
      setDrag(null);
      if (cur && cur.moved && (cur.d.x !== 0 || cur.d.y !== 0)) overlay.onCommit(cur.h, cur.d.x, cur.d.y);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    // Bound once per drag; values are read through `live`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag?.h.key]);

  // Live preview: the dragged piece with the point moved (visible lines only).
  let preview: { paths: string[]; to: Vec2 } | null = null;
  if (drag && drag.moved) {
    const g = overlay.geometryOf(drag.h.pieceId);
    if (g) {
      const moved = moveGeometryPoint(g, drag.h.point, drag.d.x, drag.d.y);
      const changed = Object.keys(moved.paths).filter((k) => moved.paths[k] !== g.paths[k]);
      preview = {
        paths: changed.map((k) => moved.paths[k]),
        to: { x: drag.h.point.x + drag.d.x, y: drag.h.point.y + drag.d.y },
      };
    }
  }
  const r = unit * 1.5;

  return (
    <g>
      {preview && (
        <g pointerEvents="none">
          {preview.paths.map((d, i) => (
            <path key={i} d={d} fill="none" stroke="#e8731a" strokeWidth={unit * 1.2}
              strokeDasharray={`${unit * 2} ${unit * 1.2}`} />
          ))}
          <line x1={drag!.h.point.x} y1={drag!.h.point.y} x2={preview.to.x} y2={preview.to.y}
            stroke="#e8731a" strokeWidth={unit * 0.5} opacity={0.6} />
          <circle cx={preview.to.x} cy={preview.to.y} r={r} fill="#e8731a" stroke="#fff" strokeWidth={unit * 0.4} />
          <text x={preview.to.x + r * 1.6} y={preview.to.y - r * 1.6} fontSize={unit * 3} fill="#e8731a" fontWeight={600}>
            {`Δx ${drag!.d.x.toFixed(1)} · Δy ${drag!.d.y.toFixed(1)} cm`}
          </text>
        </g>
      )}
      {overlay.handles.map((h) => {
        const active = drag?.h.key === h.key;
        const hot = hover === h.key || active;
        return (
          <circle
            key={h.key}
            cx={h.point.x} cy={h.point.y} r={hot ? r * 1.3 : r}
            fill={active ? "#fff" : hot ? "#1a73e8" : "#fff"}
            stroke="#1a73e8" strokeWidth={unit * 0.5}
            style={{ cursor: "move" }}
            onMouseEnter={() => setHover(h.key)}
            onMouseLeave={() => setHover((k) => (k === h.key ? null : k))}
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDrag({ h, start: toGeom(e.clientX, e.clientY), d: { x: 0, y: 0 }, moved: false });
            }}
          >
            <title>{`Drag to move this point (${h.pieceId})`}</title>
          </circle>
        );
      })}
    </g>
  );
}
