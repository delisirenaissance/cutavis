import { readFile, writeFile, mkdir } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import {
  EXT_FOR_TYPE,
  IMAGE_KINDS,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  findImageFiles,
  isImageKind,
  kindDir,
  removeImageFiles,
  safePatternName,
} from "@/lib/patternImages";

// Product pictures for the start page (see lib/patternImages.ts):
//   GET    /api/pattern-images/<design|thumbnail>/<name> → the picture, 404 if none
//   PUT    same URL, body = image bytes (png / jpeg / webp) → stores it,
//          replacing the pattern's previous picture of that kind
//   DELETE same URL → removes it

export const dynamic = "force-dynamic";

type Params = { params: { kind: string; name: string } };

function parse(params: Params["params"]) {
  const name = decodeURIComponent(params.name);
  // Only plain pattern names — no path traversal.
  if (!isImageKind(params.kind) || !safePatternName(name)) return null;
  return { kind: params.kind, name };
}

export async function GET(_req: Request, { params }: Params) {
  const p = parse(params);
  if (!p) return new Response("Not found", { status: 404 });
  const [file] = await findImageFiles(p.kind, p.name);
  if (!file) return new Response("Not found", { status: 404 });
  try {
    const data = await readFile(path.join(kindDir(p.kind), file));
    const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
    return new Response(new Uint8Array(data), {
      headers: { "Content-Type": IMAGE_TYPES[ext] ?? "application/octet-stream", "Cache-Control": "no-store" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

export async function PUT(req: Request, { params }: Params) {
  const p = parse(params);
  if (!p) return NextResponse.json({ error: "Invalid picture kind or pattern name" }, { status: 400 });
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const ext = EXT_FOR_TYPE[type];
  if (!ext) return NextResponse.json({ error: "Only PNG, JPEG and WebP pictures are supported" }, { status: 415 });
  const data = new Uint8Array(await req.arrayBuffer());
  if (data.length === 0) return NextResponse.json({ error: "Empty picture" }, { status: 400 });
  if (data.length > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: `Picture too large (max ${MAX_IMAGE_BYTES / 1024 / 1024} MB)` }, { status: 413 });
  }
  await mkdir(kindDir(p.kind), { recursive: true });
  await removeImageFiles(p.kind, p.name);
  await writeFile(path.join(kindDir(p.kind), `${p.name}${IMAGE_KINDS[p.kind].suffix}.${ext}`), data);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: Params) {
  const p = parse(params);
  if (!p) return NextResponse.json({ error: "Invalid picture kind or pattern name" }, { status: 400 });
  await removeImageFiles(p.kind, p.name);
  return NextResponse.json({ ok: true });
}
