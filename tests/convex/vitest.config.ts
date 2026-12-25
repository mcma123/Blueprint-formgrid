import { readFile } from "node:fs/promises";
import { defineConfig, type Plugin } from "vitest/config";

/**
 * Convex's bundler turns `import m from "x.wasm"` into a WebAssembly.Module; Convex Auth's
 * password hashing relies on that. This plugin does the same under Vitest.
 */
const wasmModule: Plugin = {
  name: "formgrid-wasm-module",
  enforce: "pre",
  async load(id) {
    const file = id.split("?")[0]!;
    if (!file.endsWith(".wasm")) return null;
    const b64 = (await readFile(file)).toString("base64");
    return `const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), (c) => c.charCodeAt(0));\nexport default new WebAssembly.Module(bytes);`;
  },
};

export default defineConfig({
  plugins: [wasmModule],
  test: {
    environment: "edge-runtime",
    include: ["tests/convex/**/*.test.ts"],
    // Password hashing (WASM) plus many mutations per test: 5 s is too tight on a loaded dev box.
    testTimeout: 20_000,
    server: { deps: { inline: ["convex-test", /@convex-dev\//, "password-hash-wasm"] } },
  },
});
