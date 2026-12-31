import { readFile } from "fs/promises";
import path from "path";

// Measurement figures: /api/figurines/<var> → assets/figurine_<var>.svg
// (e.g. BrU → figurine_BrU.svg). 404 if there is none. Shown via <img>, so
// any script inside an SVG never runs.

export const dynamic = "force-dynamic";

const ASSETS_DIR = path.join(process.cwd(), "assets");

export async function GET(_req: Request, { params }: { params: { name: string } }) {
  const name = decodeURIComponent(params.name);
  // Only plain variable names — no path traversal.
  if (!/^[\w-]+$/.test(name)) return new Response("Not found", { status: 404 });
  try {
    const svg = await readFile(path.join(ASSETS_DIR, `figurine_${name}.svg`));
    return new Response(new Uint8Array(svg), {
      headers: { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
