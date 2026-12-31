// Product pictures of the patterns (server side; used by the API routes).
//
//   design    → patterndesigns/<name>Design.<ext>       (uploaded in edit mode)
//   thumbnail → patternthumbnails/<name>Thumbnail.<ext> (made on "Save & done")
//
// <ext> is png, jpg, jpeg or webp. A pattern has at most one file per kind:
// writing a new picture removes the other extensions.

import { readdir, stat, unlink } from "fs/promises";
import path from "path";

export const IMAGE_KINDS = {
  design: { dir: "patterndesigns", suffix: "Design" },
  thumbnail: { dir: "patternthumbnails", suffix: "Thumbnail" },
} as const;
export type ImageKind = keyof typeof IMAGE_KINDS;

export const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};
export const EXT_FOR_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export const isImageKind = (k: string): k is ImageKind => k in IMAGE_KINDS;
export const safePatternName = (n: string) => /^[\w-]+$/.test(n);

export const kindDir = (kind: ImageKind) => path.join(process.cwd(), IMAGE_KINDS[kind].dir);

/** The existing picture files of one pattern and kind (normally 0 or 1). */
export async function findImageFiles(kind: ImageKind, name: string): Promise<string[]> {
  const prefix = `${name}${IMAGE_KINDS[kind].suffix}.`;
  try {
    const files = await readdir(kindDir(kind));
    return files.filter((f) => f.startsWith(prefix) && f.slice(prefix.length).toLowerCase() in IMAGE_TYPES);
  } catch {
    return [];
  }
}

/** Delete every picture of one pattern and kind. */
export async function removeImageFiles(kind: ImageKind, name: string): Promise<void> {
  for (const f of await findImageFiles(kind, name)) {
    await unlink(path.join(kindDir(kind), f)).catch(() => {});
  }
}

/** Which pictures exist, by pattern name: kind → version (file mtime, for
 *  cache busting). */
export async function listImages(): Promise<Record<string, Partial<Record<ImageKind, number>>>> {
  const out: Record<string, Partial<Record<ImageKind, number>>> = {};
  for (const kind of Object.keys(IMAGE_KINDS) as ImageKind[]) {
    const { suffix } = IMAGE_KINDS[kind];
    let files: string[] = [];
    try {
      files = await readdir(kindDir(kind));
    } catch {
      continue;
    }
    for (const f of files) {
      const m = f.match(new RegExp(`^([\\w-]+)${suffix}\\.(\\w+)$`));
      if (!m || !(m[2].toLowerCase() in IMAGE_TYPES)) continue;
      const s = await stat(path.join(kindDir(kind), f)).catch(() => null);
      if (!s) continue;
      (out[m[1]] ??= {})[kind] = Math.round(s.mtimeMs);
    }
  }
  return out;
}
