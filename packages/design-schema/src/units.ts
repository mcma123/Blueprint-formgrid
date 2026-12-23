import { z } from "zod";

/**
 * Units and explicit conversion rules (ADR-006).
 *
 * Internal canonical units:
 * - Mechanical geometry: millimetres (SolidCraft's design unit).
 * - Architectural / BIM geometry: metres (IFC project length unit).
 * Every conversion between them goes through these functions; no ad-hoc factors elsewhere.
 */

export const LENGTH_UNITS = ["mm", "cm", "m", "in", "ft"] as const;
export const lengthUnitSchema = z.enum(LENGTH_UNITS);
export type LengthUnit = z.infer<typeof lengthUnitSchema>;

export const ANGLE_UNITS = ["deg", "rad"] as const;
export const angleUnitSchema = z.enum(ANGLE_UNITS);
export type AngleUnit = z.infer<typeof angleUnitSchema>;

/** Exact millimetres per unit (inch and foot are defined exactly: 1 in = 25.4 mm). */
const MM_PER_UNIT: Readonly<Record<LengthUnit, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

function assertFinite(value: number, what: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${what} must be a finite number, got ${String(value)}`);
  }
}

export function toMillimetres(value: number, unit: LengthUnit): number {
  assertFinite(value, "length");
  return value * MM_PER_UNIT[unit];
}

export function fromMillimetres(valueMm: number, unit: LengthUnit): number {
  assertFinite(valueMm, "length");
  return valueMm / MM_PER_UNIT[unit];
}

export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  return fromMillimetres(toMillimetres(value, from), to);
}

export function toDegrees(value: number, unit: AngleUnit): number {
  assertFinite(value, "angle");
  return unit === "deg" ? value : (value * 180) / Math.PI;
}

/** Tolerance-aware comparison for measured-vs-requested checks (default 1 µm in mm). */
export function lengthsEqual(aMm: number, bMm: number, toleranceMm = 0.001): boolean {
  return Math.abs(aMm - bMm) <= toleranceMm;
}
