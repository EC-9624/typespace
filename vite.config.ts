import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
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
