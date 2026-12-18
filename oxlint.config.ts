import { defineConfig } from "oxlint"

export default defineConfig({
  ignorePatterns: [
    ".agent/**",
    ".agents/**",
    ".claude/**",
    ".codex/**",
    ".continue/**",
    ".cursor/**",
    ".gemini/**",
    ".opencode/**",
    ".pi/**",
    ".roo/**",
    ".windsurf/**",
    "dist/**",
    "tools/oxlint/anti-slop/**",
  ],
  plugins: ["unicorn", "typescript", "oxc", "vitest", "import"],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
  ],
  rules: {
    // Style guide guardrails
    "no-var": "error",
    "prefer-const": "error",
    "no-else-return": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-non-null-assertion": "error",
    "typescript/ban-ts-comment": "error",
    "import/no-namespace": "error",
    "import/no-cycle": "error",
    "oxc/no-barrel-file": "error",
    "unicorn/filename-case": ["error", { case: "kebabCase" }],

    // Native Oxlint performance & correctness
    "oxc/no-accumulating-spread": "error",

    // Vendored anti-slop generic rules
    "anti-slop/no-array-filter-map": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",

    // Vendored anti-slop Effect rules
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",

    // Test hygiene rules
    "vitest/max-expects": ["error", { max: 3 }],
    "vitest/no-conditional-expect": "error",
    "vitest/no-focused-tests": "error",
    "vitest/no-identical-title": "error",
    "vitest/no-standalone-expect": [
      "error",
      { additionalTestBlockFunctions: ["it.effect", "it.live", "it.scoped"] },
    ],
    "vitest/valid-title": "error",
  },
  overrides: [
    {
      files: ["src/shared/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["prosemirror-*", "drizzle-orm*", "bun:*", "node:*", "**/web/*", "**/server/*"],
                message: "src/shared/ must stay 100% pure effect + Schema (zero DOM, ProseMirror, SQL, or runtime imports).",
              },
            ],
          },
        ],
        "no-restricted-globals": [
          "error",
          "window",
          "document",
          "localStorage",
          "sessionStorage",
          "HTMLElement",
          "navigator",
        ],
      },
    },
    {
      files: ["src/web/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["drizzle-orm*", "bun:*", "**/server/*"],
                message: "Production src/web/ code must not import server or SQLite modules.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["src/web/services/*.test.ts"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
    {
      files: ["src/web/editor/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["**/ui/*", "../ui/*", "../../ui/*", "drizzle-orm*", "bun:*", "**/server/*"],
                message: "src/web/editor/ must remain strictly isolated from src/web/ui/ and server modules.",
              },
            ],
          },
        ],
      },
    },
  ],
})
