import { NextResponse } from "next/server";
import { readdir, readFile } from "fs/promises";
import path from "path";
import { partInfoOf, type PartInfo } from "@/lib/matchVariables";

// Part types, combinable types and match variables of every part file
// (file name → PartInfo). Read fresh on every request.
export const dynamic = "force-dynamic";

const PARTS_DIR = path.join(process.cwd(), "patternpartdefinitions");

export async function GET() {
  const files = (await readdir(PARTS_DIR)).filter((f) => f.endsWith(".json"));
  const out: Record<string, PartInfo> = {};
  await Promise.all(
    files.map(async (f) => {
      const name = f.slice(0, -5);
      try {
        out[name] = partInfoOf(JSON.parse(await readFile(path.join(PARTS_DIR, f), "utf-8")));
      } catch (err) {
        out[name] = {
          partTypes: [], combinableTypes: [], usedMatchVariables: [], definedMatchVariables: [], usedMatchPoints: [], definedMatchPoints: [],
          error: (err as Error).message,
        };
      }
    })
  );
  return NextResponse.json(out);
}
