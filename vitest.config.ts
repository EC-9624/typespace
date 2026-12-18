import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "**/*.test.ts",
        "**/test-*.ts",
        "**/test-*/**",
        "src/web/main.ts",
        "src/server/index.ts",
      ],
    },
  },
})
