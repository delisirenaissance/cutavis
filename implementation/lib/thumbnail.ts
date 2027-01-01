// Pattern thumbnail for the start page (made on "Save & done").
//
// The pieces (edits applied) are drawn into a standalone SVG — seam allowance
// as a light filled polygon, seam/hem lines as solid strokes, circles as
// markings; aux lines and points are left out — fitted into a 4:3 picture
// (the card's carousel ratio), then rasterised to PNG in the browser.

import type { PartPiece } from "./edits";
import { allowanceOutlines } from "./joinedOutline";

export const THUMB_W = 800;
export const THUMB_H = 600;
const PAD = 0.07; // share of the picture kept free around the pattern
const BG = "#fdfdfb"; // = .product-carousel background

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** The thumbnail as an SVG string (pattern units = cm), or null if empty. */
export function buildThumbnailSvg(pieces: PartPiece[]): string | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x); minY = Math.min(minY, y);
    maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };

  // Joined parts (pinned_to_matchpoint) share one outline with their host.
  const allowances = allowanceOutlines(pieces);
  const drawn = pieces.map((p) => {
    const g = p.geometry;
    const allowance: { x: number; y: number }[] | null = allowances[p.id] ?? null;
    const lines = Object.entries(g.paths)
      .filter(([k]) => g.lineTypes[k] !== "aux")
      .map(([k, d]) => [d, g.lineTypes[k] === "marker"] as const); // markers dotted
    const circles = Object.values(g.circles ?? {}).filter((c) => c.lineType !== "aux");
    if (g.bbox && lines.length) {
      grow(g.bbox.minX, g.bbox.minY);
      grow(g.bbox.maxX, g.bbox.maxY);
    }
    for (const q of allowance ?? []) grow(q.x, q.y);
    for (const c of circles) {
      grow(c.cx - c.r, c.cy - c.r);
      grow(c.cx + c.r, c.cy + c.r);
    }
    return { allowance, lines, circles };
  });
  if (!Number.isFinite(minX) || maxX - minX <= 0 || maxY - minY <= 0) return null;

  const w = maxX - minX, h = maxY - minY;
  const scale = Math.min((THUMB_W * (1 - 2 * PAD)) / w, (THUMB_H * (1 - 2 * PAD)) / h);
  const ox = (THUMB_W - w * scale) / 2 - minX * scale;
  const oy = (THUMB_H - h * scale) / 2 - minY * scale;
  const px = (n: number) => (n / scale).toFixed(4); // screen px → cm

  const body = drawn
    .map(({ allowance, lines, circles }) => {
      const parts: string[] = [];
      if (allowance && allowance.length > 2) {
        const pts = allowance.map((q) => `${q.x.toFixed(3)},${q.y.toFixed(3)}`).join(" ");
        parts.push(`<polygon points="${pts}" fill="#f6e9f1" stroke="#c9a3b9" stroke-width="${px(1)}"/>`);
      }
      for (const [d, marker] of lines)
        parts.push(
          marker
            ? `<path d="${esc(d)}" stroke-dasharray="0 ${px(6)}" stroke-width="${px(2.5)}"/>`
            : `<path d="${esc(d)}"/>`
        );
      for (const c of circles)
        parts.push(
          `<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}"${
            c.lineType === "marker" ? ` stroke-dasharray="0 ${px(6)}" stroke-width="${px(2.5)}"` : ""
          }/>`
        );
      return parts.join("");
    })
    .join("");

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${THUMB_W}" height="${THUMB_H}" viewBox="0 0 ${THUMB_W} ${THUMB_H}">` +
    `<rect width="100%" height="100%" fill="${BG}"/>` +
    `<g transform="translate(${ox.toFixed(3)} ${oy.toFixed(3)}) scale(${scale.toFixed(6)})" ` +
    `fill="none" stroke="#2b2f38" stroke-width="${px(2)}" stroke-linejoin="round" stroke-linecap="round">` +
    body +
    `</g></svg>`
  );
}

/** Rasterise an SVG string to a PNG blob (browser only). */
export function svgToPng(svg: string, width = THUMB_W, height = THUMB_H): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error("Canvas not available"));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png");
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not render the thumbnail"));
    };
    img.src = url;
  });
}

/** The pattern's thumbnail as PNG, or null if there is nothing to draw. */
export async function renderThumbnailPng(pieces: PartPiece[]): Promise<Blob | null> {
  const svg = buildThumbnailSvg(pieces);
  return svg ? svgToPng(svg) : null;
}
