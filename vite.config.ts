import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3001",
      "/media": "http://127.0.0.1:3001",
    },
  },
  build: {
    outDir: "dist",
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
