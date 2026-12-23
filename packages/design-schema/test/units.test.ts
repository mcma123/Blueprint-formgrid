import { describe, expect, it } from "vitest";
import {
  convertLength,
  fromMillimetres,
  lengthsEqual,
  toDegrees,
  toMillimetres,
} from "../src/index.js";

describe("length conversion (ADR-006)", () => {
  it("converts to millimetres exactly", () => {
    expect(toMillimetres(1, "m")).toBe(1000);
    expect(toMillimetres(2.5, "cm")).toBe(25);
    expect(toMillimetres(0.5, "in")).toBe(12.7); // matches SolidCraft's documented example
    expect(toMillimetres(1, "ft")).toBe(304.8);
  });

  it("round-trips metres <-> millimetres for BIM", () => {
    expect(fromMillimetres(4800, "m")).toBe(4.8);
    expect(convertLength(5, "m", "mm")).toBe(5000);
    expect(convertLength(120, "mm", "cm")).toBe(12);
  });

  it("refuses non-finite values instead of propagating NaN", () => {
    expect(() => toMillimetres(Number.NaN, "mm")).toThrow(RangeError);
    expect(() => fromMillimetres(Number.POSITIVE_INFINITY, "m")).toThrow(RangeError);
  });

  it("compares measured lengths with a tolerance", () => {
    expect(lengthsEqual(120, 120.0004)).toBe(true);
    expect(lengthsEqual(120, 120.01)).toBe(false);
    expect(lengthsEqual(120, 120.01, 0.05)).toBe(true);
  });

  it("converts angles", () => {
    expect(toDegrees(Math.PI, "rad")).toBeCloseTo(180, 12);
    expect(toDegrees(90, "deg")).toBe(90);
  });
});
