// @ts-check
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.turbo/**",
      "**/coverage/**",
      ".vendor/**",
      "convex/_generated/**",
      "**/.venv/**",
      "**/.spike/**",
      "**/.test-work/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // tsconfig enables noUncheckedIndexedAccess, so every array/record read is
      // `T | undefined`; `!` is used only on indices already bounds-checked in the same scope.
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
);
