import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Inline PostCSS config: Tailwind v4 runs as a Vite plugin, and this stops Vite from
  // picking up any postcss.config.* in a folder above the repository.
  css: { postcss: { plugins: [] } },
  server: { port: 5180, strictPort: true, host: "127.0.0.1" },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.tsx"],
    setupFiles: ["test/setup.ts"],
  },
});
