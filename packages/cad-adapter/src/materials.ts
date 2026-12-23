/**
 * Engine material library (SolidCraft 0.69.1 `material.list`, read from the installed engine
 * in the Phase 2 spike). Mass comes from the engine's own density; nothing is estimated here.
 * A spec material that is not in this list is reported as unknown, never approximated.
 */
export const ENGINE_MATERIALS: Readonly<Record<string, number>> = {
  Steel: 7.85,
  "Stainless Steel": 8,
  Aluminum: 2.7,
  Brass: 8.5,
  Copper: 8.96,
  Titanium: 4.43,
  "Cast Iron": 7.2,
  "ABS Plastic": 1.06,
  PLA: 1.24,
  Nylon: 1.14,
  Polycarbonate: 1.2,
  Oak: 0.75,
  Glass: 2.5,
};

/** Spellings that unambiguously name one library material. */
const ALIASES: Readonly<Record<string, string>> = {
  aluminium: "Aluminum",
  abs: "ABS Plastic",
  "abs plastic": "ABS Plastic",
  pc: "Polycarbonate",
  stainless: "Stainless Steel",
  polyamide: "Nylon",
  pa6: "Nylon",
};

/** The engine library name for a spec material name, or null when it is not in the library. */
export function engineMaterialName(name: string): string | null {
  const n = name.trim().toLowerCase();
  const exact = Object.keys(ENGINE_MATERIALS).find((m) => m.toLowerCase() === n);
  return exact ?? ALIASES[n] ?? null;
}
