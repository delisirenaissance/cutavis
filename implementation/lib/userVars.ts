// part_specific_user_definable_variables: each entry is either a plain number
//   "topLength": 44
// or a struct
//   "topLength": { "descriptor": "top length", "value": 44, "minvalue": 0, "maxvalue": 100 }
// (descriptor, minvalue, maxvalue optional; keys case-insensitive, also
// accepted: description / min / max). The descriptor is the label shown in
// "Customize pattern"; formulas always use the variable NAME. The value used
// in formulas is clamped to [min, max].

import type { PartDef, UserVarDef } from "./types";

export interface UserVarSpec {
  value: number;
  descriptor?: string;
  min?: number;
  max?: number;
}

const num = (v: unknown): number | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};

/** Read one entry; null (with a reason) if it can't be used. */
export function parseUserVar(raw: unknown): { spec: UserVarSpec } | { error: string } {
  const n = num(raw);
  if (n !== undefined) return { spec: { value: n } };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: `must be a number or { "descriptor", "value", "minvalue", "maxvalue" }, got ${JSON.stringify(raw)}` };
  }
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) o[k.toLowerCase()] = v;
  const value = num(o.value);
  if (value === undefined) return { error: `"value" must be a number, got ${JSON.stringify(o.value)}` };
  const min = num(o.minvalue ?? o.min);
  const max = num(o.maxvalue ?? o.max);
  if (min !== undefined && max !== undefined && min > max) {
    return { error: `minvalue ${min} is greater than maxvalue ${max}` };
  }
  const d = o.descriptor ?? o.description;
  return {
    spec: {
      value,
      ...(typeof d === "string" && d.trim() ? { descriptor: d.trim() } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    },
  };
}

export function clampToSpec(spec: { min?: number; max?: number }, v: number): number {
  if (spec.min !== undefined && v < spec.min) return spec.min;
  if (spec.max !== undefined && v > spec.max) return spec.max;
  return v;
}

/** The usable entries of a part, by name (unusable ones are left out). */
export function userVarSpecs(part: Pick<PartDef, "part_specific_user_definable_variables"> | null | undefined): Record<string, UserVarSpec> {
  const out: Record<string, UserVarSpec> = {};
  for (const [k, raw] of Object.entries(part?.part_specific_user_definable_variables ?? {})) {
    const r = parseUserVar(raw);
    if ("spec" in r) out[k] = r.spec;
  }
  return out;
}

/** Name → value for the formula scope (clamped to min/max). */
export function userVarValues(part: Pick<PartDef, "part_specific_user_definable_variables"> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, s] of Object.entries(userVarSpecs(part))) out[k] = clampToSpec(s, s.value);
  return out;
}

/** Problems to report, keyed like other part errors. */
export function userVarErrors(part: Pick<PartDef, "part_specific_user_definable_variables"> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(part?.part_specific_user_definable_variables ?? {})) {
    const r = parseUserVar(raw);
    if ("error" in r) out[`user variable ${k}`] = r.error;
    else {
      const c = clampToSpec(r.spec, r.spec.value);
      if (c !== r.spec.value) {
        out[`user variable ${k}`] = `value ${r.spec.value} is outside ${r.spec.min ?? "−∞"} … ${r.spec.max ?? "∞"}; ${c} is used`;
      }
    }
  }
  return out;
}

/** Just the raw value of an entry (for checking a text patch). */
export function rawUserVarValue(raw: UserVarDef | number | undefined): number | undefined {
  const r = parseUserVar(raw);
  return "spec" in r ? r.spec.value : undefined;
}

/** Temporary overrides (name → value, e.g. from "Customize pattern") for the
 *  names this part defines, clamped to the part's own limits. */
export function customOverridesFor(
  part: Pick<PartDef, "part_specific_user_definable_variables"> | null | undefined,
  overrides: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  const specs = userVarSpecs(part);
  for (const [k, v] of Object.entries(overrides)) {
    if (specs[k] && Number.isFinite(v)) out[k] = clampToSpec(specs[k], v);
  }
  return out;
}
