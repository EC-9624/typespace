import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

const rootDir = import.meta.dirname

export default defineConfig({
  root: path.resolve(rootDir, "apps/web"),
  plugins: [tailwindcss()],
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      "/api": "http://localhost:3001",
      "/media": "http://localhost:3001",
    },
  },
  build: {
    outDir: path.resolve(rootDir, "dist"),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("/node_modules/prosemirror-") ||
            id.includes("/node_modules/orderedmap/") ||
            id.includes("/node_modules/rope-sequence/") ||
            id.includes("/node_modules/w3c-keyname/")
          ) {
            return "prosemirror"
          }

          if (id.includes("/node_modules/effect/")) {
            return "effect"
          }

          return undefined
        },
      },
    },
  },
})
