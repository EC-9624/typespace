# Typespace

> **Beta (`0.1.0-beta.1`)**: Typespace is under active beta development focused on its Effect 4.2 full-stack web application and Bun/SQLite server. (The paused Rust/GPUI desktop prototype is preserved on the local `archive/native-gpui` branch.)

A minimalist, modular WYSIWYG personal memo and productivity workspace built as a single TypeScript package with **Effect 4.2** (`effect/ui` + `effect/http-api`), **Vanilla ProseMirror**, **Tailwind CSS**, **Drizzle ORM**, and **Bun** (`bun:sqlite`). Zero React, zero TipTap.

### Highlights
- **Canvas-first, zero static toolbar** — inline formatting lives in a floating selection bubble; blocks live behind `/`, Markdown shortcuts (`# `, `## `, `> `, `[] `, `---`, ```` ``` ````), and a hover-revealed `+` / `⋮⋮` gutter.
- **Modular blocks** — paragraphs, headings, interactive checklists, callouts, pull quotes, code blocks, dividers, and resizable image blocks (paste, drag-and-drop, file upload, or URL) driven by `BLOCK_REGISTRY` (`src/shared/domain/blocks.ts`) with drag-to-reorder and a vertical `Turn into` menu.
- **Filesystem-like navigation & Directory View** — arbitrarily nested directories (`parentId`) with tree guides, split sidebar clicks (chevron toggles expand/collapse; folder row opens a calm List/Grid **Directory View** with `+ New Note`, `+ New Folder`, and subfolder drag-and-drop), root `Workspace` entry, clickable full-path breadcrumbs, `⌘K` quick search palette, silent-on-idle save indicator, Light (*Warm Alabaster*) / Dark (*Soft Obsidian*) themes, Markdown export, and instant delete with Undo toast.
- **Extensible view & file-type architecture** — `WorkspaceView` (`Directory` | `File`) and `FileKind` (`"note"` today, ready for future `canvas` or `database` file types) persisted end-to-end across SQLite, sync, and the web client.
- **Local-first by default, live multi-tab sync when connected** — zero backend required in the browser (`localStorage`), with a swappable Effect `Layer` for the bundled Bun + Drizzle/`bun:sqlite` server with optimistic locking and live SSE sync.

---

## Quick Start

```bash
bun install
```

| Mode | Command | What runs |
| :--- | :--- | :--- |
| **Local-first (default)** | `bun run dev` | Vite frontend backed by `localStorage` (zero backend required) |
| **Full-stack dev** | `bun run dev:fullstack` | Bun HTTP server (`:3001`, SQLite `:memory:`) + Vite (`:5173`, `VITE_API_MODE=http`) |
| **SQLite server** | `DATABASE_PATH=data/typespace.db bun run server` | Persistent SQLite (`bun:sqlite` + Drizzle) + local disk media (`data/media`) |
| **Full check gate** | `bun run check` | Oxlint (`anti-slop` + style rules) + `tsc --noEmit` + `effect-tsgo diagnostics` + Vitest suite |
| **Production build** | `bun run build` | Bundles client into `dist/` (can be served by setting `STATIC_DIR=dist`) |

Optional server environment variables (`src/server/index.ts`):
- `HOST` (default `127.0.0.1`; set `HOST=0.0.0.0` explicitly for LAN or container deployments)
- `PORT` (default `3001`)
- `DATABASE_PATH` (or fallback `DATABASE_URL`; omit or set `:memory:` for zero-config in-memory SQLite; set a `.db` path for persistent WAL SQLite on disk)
- `MEDIA_DIR` (default `data/media`, used when `DATABASE_PATH` is set)
- `CORS_ORIGINS` (comma-separated origins; defaults to localhost dev/server origins)
- `API_TOKEN` (when set, requires `Authorization: Bearer <token>` on `/api/*`)
- `STATIC_DIR` (when set, serves built SPA files and `index.html` fallback)

### Security & Deployment Notes
- **Local-only by default**: `src/server/index.ts` binds to `127.0.0.1` and caps request bodies at 12 MB (`MAX_MEDIA_BYTE_SIZE` is 10 MB). When exposing the server beyond localhost, set `API_TOKEN` and restrict `CORS_ORIGINS`.
- **`VITE_API_TOKEN` is for local/private builds only**: Vite inlines `VITE_*` variables into the client JS bundle. Never set `VITE_API_TOKEN` when serving a public SPA — for internet-facing personal deployments, protect Typespace behind reverse-proxy authentication (such as Cloudflare Access, Tailscale, or an auth proxy).
- **Media URLs**: Confirmed uploads under `GET /media/:wsId/:filename` are served as unguessable UUID capability URLs with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `Cache-Control: private` when `API_TOKEN` is set (`public` otherwise), so `<img>` tags load without custom headers while blocking script execution and shared-proxy caching on protected instances.

---

## Effect in 5 Minutes (For Non-Effect Developers)

New to Effect? See the official [Effect Docs](https://effect.website/docs) and [Effect UI Docs](https://ui.effect.website/). If you are coming from React, Redux, or Express, every Effect concept in this codebase maps directly to a familiar idea:

| Effect Concept | Familiar Equivalent | How Typespace Uses It |
| :--- | :--- | :--- |
| **`Effect<A, E, R>`** | A lazy `Promise<A>` that also declares its errors (`E`) and dependencies (`R`) | Nothing runs until `Effect.runFork` ([main.ts](src/web/main.ts)) or `HttpRouter.toWebHandler` ([server/index.ts](src/server/index.ts)) executes it. |
| **`Effect.gen` + `yield*`** | `async`/`await` + dependency lookup + typed error propagation | Replaces nested `.then()` and untyped `try`/`catch`. |
| **`Context.Service`** | TypeScript interface for DI ("what I need") | `WorkspaceSyncService`, `WorkspaceEventsClient`, `EditorEngineService`, `ServerRepoService`, `WorkspaceEventsService`, `MediaService`. |
| **`Layer`** | DI Provider ("how to build it") | Swaps `localStorage` vs HTTP sync, or `:memory:` vs file-backed SQLite, at startup without touching UI or route code. |
| **`Schema.TaggedError` + `catchTag`** | Typed error classes with exhaustive handling | Server errors (`PageNotFoundError`, `VersionConflictError`) map straight to HTTP `404`/`409` via `HttpApi`. |
| **`Effect.acquireRelease`** | Guaranteed `try`/`finally` bound to a component or server lifecycle | Closes SQLite DBs, destroys ProseMirror views, and removes DOM listeners automatically on unmount/shutdown. |
| **`Html.component`** | Pure Elm / Redux component (`props`, `model`, `update`, `view`) | No hooks or `useEffect`. `update` is pure and returns next state + declarative `.run(Command)` / `.emit(Event)`. |
| **`UiSchema.TaggedEnum`** | Action creators (`{ _tag, ...payload }`) backed by a `Schema` | `AppMessage.ClickedToggleSidebar()` returns `{ _tag: "ClickedToggleSidebar" }`; `effect/ui` calls `update[msg._tag]($, msg)`. |
| **`Command.Service`** | Async thunk with built-in cancellation | `ScheduleDebouncedSave` (`mode: "switch"`) auto-cancels any previous 600ms quiet debounce when the user keeps typing before flushing `SaveWorkspace`. |
| **`Mount`** | Scoped `useEffect` + `useRef` | Runs setup when a DOM node mounts and cleanup when it unmounts (`MountProseMirror`, `MountMenuFocus`, `MountThemeSync`). |

### Vocabulary Cheat Sheet
- **`Message`**: Internal action inside one component (`AppMessage`, `SidebarMessage`, `SearchPaletteMessage`).
- **`Event`**: Output a child component emits *up* to its parent (`SidebarEvents`, `SearchPaletteEvents`, `DirectoryViewEvents`).
- **`Action`**: Command sent from UI *into* the isolated ProseMirror island (`EditorAction`).
- **`Command`**: Side effect scheduled from `init`/`update` via `.run(...)` (`LoadWorkspace`, `SaveWorkspace`).
- **`Mount`**: Scoped Effect attached to a DOM node via `.onMount(...)`.
- **`Service` / `Layer`**: Abstract capability interface / concrete wired implementation.

---

## End-to-End Architecture

```text
  Web Client (src/web/)
  ┌────────────────────────────────────────────┐
  │ effect/ui Shell (AppShell)                 │
  │  AppModel ──▶ view ──▶ DOM                 │
  │  WorkspaceSyncService (local / HTTP)       │
  │  WorkspaceEventsClient (SSE stream)        │
  │  EditorEngineService (ProseMirror island)  │
  └─────────────────────┬──────────────────────┘
                        │ HttpApi + x-typespace-client-id + SSE
                        ▼
  Bun Server (src/server/index.ts → src/server/http/router.ts)
  • CORS + optional Bearer Auth + HttpApiBuilder + MediaBinaryRoutes + WorkspaceEventsRoutes
  • ServerRepoService (Drizzle + bun:sqlite — :memory: default or DATABASE_PATH)
  • WorkspaceEventsService (PubSub → GET /api/workspaces/:wsId/events SSE frames)
  • MediaService (magic-byte checks, confirm verification, orphan sweep)
```

---

## How to Add Things (Cookbook)

1. **Add a UI action or button**
   - Add a tag to the component's `UiSchema.TaggedEnum` (e.g. `SidebarMessage` in [sidebar.ts](src/web/ui/features/sidebar/sidebar.ts)).
   - Handle that tag in `update` (return `$.evolve(...)`, `.emit(...)`, or `.run(...)`).
   - Emit it from `.on("click", () => SidebarMessage.YourTag())` in `view` (or add a callback prop on stateless render helpers like `renderHeader` / `renderUndoToast`).
2. **Add a ProseMirror command or block**
   - Add the block schema to [document.ts](src/shared/domain/document.ts), its descriptor to [blocks.ts](src/shared/domain/blocks.ts), and its ProseMirror spec to [schema.ts](src/web/editor/schema.ts).
   - Add an `EditorAction` case in [contract.ts](src/web/editor/contract.ts) and implement the pure transaction in `src/web/editor/commands/`.
3. **Add a new file type or top-level workspace view**
   - Add a `FileKind` literal or `WorkspaceView` case in [document.ts](src/shared/domain/document.ts) and render it in [app-shell-view.ts](src/web/ui/shell/app-shell-view.ts).
4. **Add a server endpoint**
   - Add request/response `Schema`s in [contracts.ts](src/shared/api/contracts.ts) and declare the route in [typespace-api.ts](src/shared/api/typespace-api.ts).
   - Implement the method on `ServerRepoService` in `src/server/repos/drizzle-server-repo.ts` and bind the thin handler in `src/server/http/api-handlers.ts`. The frontend `TypespaceApiClient` picks up the new typed endpoint automatically.
5. **Add a test**
   - Pure logic → plain `it(...)`
   - Effect services / timers → `it.effect(...)` with explicit `Layer`s and `TestClock`
   - Component state machine → `Story.make(...)` ([app-shell.test.ts](src/web/ui/shell/app-shell.test.ts))
   - Single UI component DOM + events → `HtmlScene.make(...)` ([header.test.ts](src/web/ui/features/header/header.test.ts))
   - Full wired UI + Layers → `HtmlPlay.make(...)`

---

## Further Reading

### Project Docs
- [ARCHITECTURE.md](ARCHITECTURE.md) — System topology, SQLite schema, `HttpApi` contract, and layer strategy.
- [DESIGN.md](DESIGN.md) — Visual tokens, 2-zone layout, anti-goals, and menu specs.
- [STYLE_GUIDE.md](STYLE_GUIDE.md) — Code style, Effect conventions, and testing rules.

### External Docs (Effect & ProseMirror)
- [Effect Documentation](https://effect.website/docs) — Core `Effect`, [Schema](https://effect.website/docs/schema/introduction), and [Layers / Requirements Management](https://effect.website/docs/requirements-management/layers).
- [Effect UI Documentation](https://ui.effect.website/) — Interactive walkthrough and [Effect UI overview](https://ui.effect.website/article.md) (`Html.component`, `UiSchema.TaggedEnum`, `Command`, `Mount`, `Story`/`HtmlScene`).
- [Effect GitHub Repository](https://github.com/Effect-TS/effect) — Effect v4 source & release notes.
- [ProseMirror Guide](https://prosemirror.net/docs/guide/) — Document schema, transactions, plugins, and NodeViews used inside `src/web/editor/`.

---

## License

[MIT](LICENSE)
