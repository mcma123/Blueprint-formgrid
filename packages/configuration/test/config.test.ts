import { describe, expect, it } from "vitest";
import { loadPublicConfig } from "../src/index.js";

describe("public configuration", () => {
  it("defaults to FORMGRID with optional integrations off", () => {
    expect(loadPublicConfig({})).toEqual({
      PRODUCT_NAME: "FORMGRID",
      FEATURE_NEO4J: false,
      FEATURE_APIFY: false,
    });
  });

  it("lets the product name be renamed", () => {
    expect(loadPublicConfig({ PRODUCT_NAME: "Atlas CAD" }).PRODUCT_NAME).toBe("Atlas CAD");
  });

  it("parses feature flags strictly", () => {
    expect(loadPublicConfig({ FEATURE_NEO4J: "1" }).FEATURE_NEO4J).toBe(true);
    expect(() => loadPublicConfig({ FEATURE_NEO4J: "yes" })).toThrow(/FEATURE_NEO4J/);
  });
});
