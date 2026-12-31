"use client";

// Plot overlay for the "Draw line" tool. Click the start, then the end — both
// on lines of a piece (snapped to line start/end points, or, with snapping
// off, to any point of a line). Once both exist, the two ends and the two
// Bézier control points can be dragged until the page commits the line.

import { useEffect, useRef, useState } from "react";
import type { GeometryResult } from "@/lib/geometry";
import { bezierToPath, type Bezier, type Vec2 } from "@/lib/split";
import { snapToLineEnd, snapToLinePoint, type LineHit } from "@/lib/drawLine";

export interface DrawLineOverlay {
  pieces: { id: string; geometry: GeometryResult }[];
  /** Snap to line start/end points (else: any point of a line). */
  snap: boolean;
  includeAux: boolean;
  from: LineHit | null;
  to: LineHit | null;
  /** The line's current shape (once both ends exist). */
  preview: Bezier | null;
  onPlace: (hit: LineHit) => void;
  onMoveEnd: (which: "from" | "to", hit: LineHit) => void;
  onMoveControl: (which: "c1" | "c2", p: Vec2) => void;
}

type Drag = "from" | "to" | "c1" | "c2";

export function DrawLineLayer({
  overlay,
  box,
  unit,
  toGeom,
}: {
  overlay: DrawLineOverlay;
  box: { x: number; y: number; w: number; h: number };
  unit: number;
  toGeom: (clientX: number, clientY: number) => Vec2;
}) {
  const { from, to, preview, snap } = overlay;
  const [hover, setHover] = useState<LineHit | null>(null);
  const [cursor, setCursor] = useState<Vec2 | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);

  // Hit test on the allowed pieces: the end must lie on the start's piece
  // (and a dragged end on the other end's piece).
  function hitAt(g: Vec2, only?: string): LineHit | null {
    const pieces = only ? overlay.pieces.filter((p) => p.id === only) : overlay.pieces;
    return snap
      ? snapToLineEnd(pieces, g, unit * 6, overlay.includeAux)
      : snapToLinePoint(pieces, g, unit * 4, overlay.includeAux);
  }

  const phase = !from ? "start" : !to ? "end" : "adjust";

  function onMove(e: React.MouseEvent) {
    if (drag) return;
    const g = toGeom(e.clientX, e.clientY);
    setCursor(g);
    setHover(phase === "adjust" ? null : hitAt(g, from?.pieceId));
  }

  function onDown(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (phase === "adjust") return;
    const h = hitAt(toGeom(e.clientX, e.clientY), from?.pieceId);
    if (!h) return;
    if (from && h.line === from.line && Math.abs(h.t - from.t) < 1e-9) return; // same point
    overlay.onPlace(h);
    setHover(null);
  }

  // Dragging a handle: follow the pointer anywhere (window listeners).
  const dragRef = useRef<(e: MouseEvent) => void>(() => {});
  dragRef.current = (e: MouseEvent) => {
    if (!drag) return;
    const g = toGeom(e.clientX, e.clientY);
    if (drag === "c1" || drag === "c2") {
      overlay.onMoveControl(drag, g);
      return;
    }
    const other = drag === "from" ? to : from;
    const h = hitAt(g, other?.pieceId);
    setHover(h);
    if (h && !(other && h.line === other.line && Math.abs(h.t - other.t) < 1e-9)) overlay.onMoveEnd(drag, h);
  };
  useEffect(() => {
    if (!drag) return;
    const move = (e: MouseEvent) => dragRef.current(e);
    const up = () => {
      setDrag(null);
      setHover(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [drag]);

  const startDrag = (which: Drag) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDrag(which);
  };

  // Rubber band from the start to the hovered point (or the cursor).
  const rubber = from && !to ? hover?.point ?? cursor : null;
  const r = unit * 1.6;
  const controls = preview ? [preview[1], preview[2]] : null;

  return (
    <g>
      <rect
        x={box.x} y={box.y} width={box.w} height={box.h}
        fill="transparent" style={{ cursor: phase === "adjust" ? "default" : "crosshair" }}
        onMouseMove={onMove} onMouseDown={onDown}
        onMouseLeave={() => { if (!drag) { setHover(null); setCursor(null); } }}
      />

      {rubber && from && (
        <line
          x1={from.point.x} y1={from.point.y} x2={rubber.x} y2={rubber.y}
          stroke="#e8731a" strokeWidth={unit * 0.8} strokeDasharray={`${unit * 2} ${unit * 1.2}`}
          opacity={hover ? 1 : 0.5} pointerEvents="none"
        />
      )}

      {preview && (
        <path d={bezierToPath(preview)} fill="none" stroke="#e8731a" strokeWidth={unit * 1.3} pointerEvents="none" />
      )}

      {/* Control points: hollow squares with tangent lines (draggable). */}
      {preview && controls && (
        <>
          <line x1={preview[0].x} y1={preview[0].y} x2={controls[0].x} y2={controls[0].y}
            stroke="#e8731a" strokeWidth={unit * 0.4} opacity={0.7} pointerEvents="none" />
          <line x1={preview[3].x} y1={preview[3].y} x2={controls[1].x} y2={controls[1].y}
            stroke="#e8731a" strokeWidth={unit * 0.4} opacity={0.7} pointerEvents="none" />
          {(["c1", "c2"] as const).map((k, i) => (
            <rect
              key={k}
              x={controls[i].x - r} y={controls[i].y - r} width={r * 2} height={r * 2}
              fill="#fff" stroke="#e8731a" strokeWidth={unit * 0.5}
              style={{ cursor: "move" }}
              onMouseDown={startDrag(k)}
            >
              <title>Drag to curve the line</title>
            </rect>
          ))}
        </>
      )}

      {/* Hover target: where a click would place the point. */}
      {hover && (
        <circle cx={hover.point.x} cy={hover.point.y} r={r * 1.3}
          fill="none" stroke="#1a73e8" strokeWidth={unit * 0.6} pointerEvents="none" />
      )}

      {/* End points (draggable once both exist). */}
      {([["from", from], ["to", to]] as const).map(([k, h]) =>
        h ? (
          <circle
            key={k}
            cx={h.point.x} cy={h.point.y} r={r}
            fill="#e8731a" stroke="#fff" strokeWidth={unit * 0.4}
            style={{ cursor: phase === "adjust" ? "grab" : "default" }}
            onMouseDown={phase === "adjust" ? startDrag(k) : undefined}
            pointerEvents={phase === "adjust" ? "all" : "none"}
          >
            <title>{`${k === "from" ? "Start" : "End"} on ${h.line} (t = ${h.t.toFixed(3)})`}</title>
          </circle>
        ) : null
      )}
    </g>
  );
}
