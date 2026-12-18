import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "**/*.test.ts",
        "src/web/editor/test-helpers.ts",
        "src/web/main.ts",
        "src/server/index.ts",
      ],
    },
  },
})
