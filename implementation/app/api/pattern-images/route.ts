import { NextResponse } from "next/server";
import { listImages } from "@/lib/patternImages";

// Which product pictures exist: { <pattern>: { design?: version,
// thumbnail?: version } }, version = file mtime (for cache busting).
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await listImages());
}
