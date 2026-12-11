# Typespace

A minimalist, modular WYSIWYG personal memo and productivity workspace — available as a **web app** built with **Effect 4.2** (`effect/ui`), **Vanilla ProseMirror**, **Tailwind CSS**, and **Bun** (with an optional SQLite server), plus a **native desktop app** in [`native/`](native/) built with **Rust**, **GPUI**, and **[prosemirror-rs](https://github.com/EC-9624/prosemirror-rs)** sharing the same design system and ProseMirror document schema.

### Highlights
- **Canvas-first, zero static toolbar** — inline formatting lives in a floating selection bubble; blocks live behind `/`, Markdown shortcuts (`# `, `## `, `> `, `[] `, `---`, ```` ``` ````), and a hover-revealed `+` / `⋮⋮` gutter.
- **Modular blocks** — paragraphs, headings, interactive checklists, callouts, pull quotes, code blocks, dividers, and resizable image blocks (paste, drag-and-drop, file upload, or URL) with drag-to-reorder and a vertical `Turn into` menu.
- **Calm workspace chrome** — collapsible folders, drag-to-reorder sidebar, `⌘K` quick search palette, silent-on-idle save indicator, Light (*Warm Alabaster*) / Dark (*Soft Obsidian*) themes, Markdown export, and instant delete with Undo toast.
- **Local-first by default** — zero backend required in the browser (`localStorage`) or native app (atomic JSON), with a swappable Effect `Layer` for a Bun + Drizzle/SQLite full-stack server.

---

## Quick Start

### Web App (Effect 4.2 + ProseMirror + Bun)

```bash
bun install
```

| Mode | Command | What runs |
| :--- | :--- | :--- |
| **Local-first (default)** | `bun run dev` | Vite frontend backed by `localStorage` (zero backend required) |
| **Full-stack dev** | `bun run dev:fullstack` | Bun HTTP server (`:3001`) + Vite (`:5173`, `VITE_API_MODE=http`) |
| **SQLite server** | `DATABASE_PATH=data/typespace.db bun run server` | Persistent SQLite (`bun:sqlite` + Drizzle) + local disk media (`data/media`) |
| **Full check gate** | `bun run check` | Oxlint (`anti-slop` + style rules) + `tsc --noEmit` + Vitest suite |
| **Production build** | `bun run build` | Bundles client into `dist/` (can be served by setting `STATIC_DIR=dist`) |

Optional server environment variables (`src/server/index.ts`):
- `PORT` (default `3001`)
- `DATABASE_PATH` (omit for in-memory repo; set a `.db` path for SQLite)
- `MEDIA_DIR` (default `data/media`)
- `CORS_ORIGINS` (comma-separated origins; defaults to localhost dev/server origins)
- `API_TOKEN` (when set, requires `Authorization: Bearer <token>` on `/api/*`)
- `STATIC_DIR` (when set, serves built SPA files and `index.html` fallback)

### Native Desktop App (Rust + GPUI + `prosemirror-rs`)

Requires Rust (`native/rust-toolchain.toml` pins `1.100.0` via `rustup`).

```bash
cd native
cargo run          # Launch the GPU-accelerated desktop app
cargo test         # Run native unit tests
cargo clippy --all-targets
```

Workspace data and imported images persist locally under your OS app data directory (`~/Library/Application Support/Typespace/` on macOS, `$XDG_DATA_HOME/typespace/` on Linux).

---

## Effect in 5 Minutes (For Non-Effect Developers)

New to Effect? See the official [Effect Docs](https://effect.website/docs) and [Effect UI Docs](https://ui.effect.website/). If you are coming from React, Redux, or Express, every Effect concept in this codebase maps directly to a familiar idea:

| Effect Concept | Familiar Equivalent | How Typespace Uses It |
| :--- | :--- | :--- |
| **`Effect<A, E, R>`** | A lazy `Promise<A>` that also declares its errors (`E`) and dependencies (`R`) | Nothing runs until `Effect.runFork` ([main.ts](src/client/main.ts)) or `HttpRouter.toWebHandler` ([server/index.ts](src/server/index.ts)) executes it. |
| **`Effect.gen` + `yield*`** | `async`/`await` + dependency lookup + typed error propagation | Replaces nested `.then()` and untyped `try`/`catch`. |
| **`Context.Service`** | TypeScript interface for DI ("what I need") | `WorkspaceSyncService`, `EditorEngineService`, `ServerRepoService`, `MediaService`. |
| **`Layer`** | DI Provider ("how to build it") | Swaps `localStorage` vs HTTP sync, or InMemory vs SQLite, at startup without touching UI or route code. |
| **`Schema.TaggedError` + `catchTag`** | Typed error classes with exhaustive handling | Server errors (`PageNotFoundError`, `VersionConflictError`) map straight to HTTP `404`/`409` via `HttpApi`. |
| **`Effect.acquireRelease`** | Guaranteed `try`/`finally` bound to a component or server lifecycle | Closes SQLite DBs, destroys ProseMirror views, and removes DOM listeners automatically on unmount/shutdown. |
| **`Html.component`** | Pure Elm / Redux component (`props`, `model`, `update`, `view`) | No hooks or `useEffect`. `update` is pure and returns next state + declarative `.run(Command)` / `.emit(Event)`. |
| **`UiSchema.TaggedEnum`** | Action creators (`{ _tag, ...payload }`) backed by a `Schema` | `AppMessage.ClickedToggleSidebar()` returns `{ _tag: "ClickedToggleSidebar" }`; `effect/ui` calls `update[msg._tag]($, msg)`. |
| **`Command.Service`** | Async thunk with built-in cancellation | `ScheduleDebouncedSave` (`mode: "switch"`) auto-cancels any previous 600ms quiet debounce when the user keeps typing before flushing `SaveWorkspace`. |
| **`Mount`** | Scoped `useEffect` + `useRef` | Runs setup when a DOM node mounts and cleanup when it unmounts (`MountProseMirror`, `MountMenuFocus`, `MountThemeSync`). |

### Vocabulary Cheat Sheet
- **`Message`**: Internal action inside one component (`AppMessage`, `HeaderMessage`, `SidebarMessage`).
- **`Event`**: Output a child component emits *up* to its parent (`HeaderEvents`, `SidebarEvents`).
- **`Action`**: Command sent from UI *into* the isolated ProseMirror island (`EditorAction`).
- **`Command`**: Side effect scheduled from `init`/`update` via `.run(...)` (`LoadWorkspace`, `SaveWorkspace`).
- **`Mount`**: Scoped Effect attached to a DOM node via `.onMount(...)`.
- **`Service` / `Layer`**: Abstract capability interface / concrete wired implementation.

---

## End-to-End Architecture

```text
  Browser (src/client/main.ts)
  ┌─────────────────────────────────────────────────────────────────────┐
  │ effect/ui Shell (AppShell)                                          │
  │  AppModel ──▶ view(h, model) ──▶ DOM (Sidebar, Header, Canvas)      │
  │     ▲                                 │ click / input / key         │
  │     │                                 ▼                             │
  │  update[msg._tag]($, msg) ◀── AppMessage ({ _tag, ...payload })     │
  │     │ .run(Command)                   ▲ .onMount(MountProseMirror)  │
  └─────┼─────────────────────────────────┼─────────────────────────────┘
        │ yield*                          │ Stream<EditorEvent>
        ▼                                 ▼
  WorkspaceSyncService            EditorEngineService (ProseMirror)
  • localStorage (default)        • Isolated in src/client/editor/
  • or HttpApiClient +            • PubSub ──▶ DocChanged / Selection
    localStorage crash buffer     • Image uploads ──▶ ClientMediaService
        │
        │ Typed HttpApi (src/shared/api/typespace-api.ts)
        ▼
  Bun Server (src/server/index.ts → src/server/http/router.ts)
  • CORS + optional Bearer Auth + HttpApiBuilder + MediaBinaryRoutes
  • ServerRepoService (Drizzle/bun:sqlite or InMemory)
  • MediaService (magic-byte checks, confirm verification, orphan sweep)
```

---

## How to Add Things (Cookbook)

1. **Add a UI action or button**
   - Add a tag to the component's `UiSchema.TaggedEnum` (e.g. `HeaderMessage` in [header.ts](src/client/ui/features/header/header.ts)).
   - Handle that tag in `update` (return `$.evolve(...)`, `.emit(...)`, or `.run(...)`).
   - Emit it from `.on("click", () => HeaderMessage.YourTag())` in `view`.
2. **Add a ProseMirror command or block**
   - Add the block schema to [document.ts](src/shared/domain/document.ts) and [schema.ts](src/client/editor/schema.ts).
   - Add an `EditorAction` case in [contract.ts](src/client/editor/contract.ts) and implement the pure transaction in `src/client/editor/commands/`.
3. **Add a server endpoint**
   - Add request/response `Schema`s in [contracts.ts](src/shared/api/contracts.ts) and declare the route in [typespace-api.ts](src/shared/api/typespace-api.ts).
   - Implement the method on `ServerRepoService` (both Drizzle and InMemory) and bind the thin handler in `src/server/features/`. The frontend `TypespaceApiClient` picks up the new typed endpoint automatically.
4. **Add a test**
   - Pure logic → plain `it(...)`
   - Effect services / timers → `it.effect(...)` with explicit `Layer`s and `TestClock`
   - Component state machine → `Story.make(...)` ([app-shell.test.ts](src/client/ui/shell/app-shell.test.ts))
   - Single UI component DOM + events → `HtmlScene.make(...)` ([header.test.ts](src/client/ui/features/header/header.test.ts))
   - Full wired UI + Layers → `HtmlPlay.make(...)`

---

## Further Reading

### Project Docs
- [ARCHITECTURE.md](ARCHITECTURE.md) — System topology, SQLite schema, `HttpApi` contract, and layer strategy.
- [DESIGN.md](DESIGN.md) — Visual tokens, 2-zone layout, anti-goals, and menu specs.
- [STYLE_GUIDE.md](STYLE_GUIDE.md) — Code style, Effect conventions, and testing rules.

### External Docs (Effect, ProseMirror & GPUI)
- [Effect Documentation](https://effect.website/docs) — Core `Effect`, [Schema](https://effect.website/docs/schema/introduction), and [Layers / Requirements Management](https://effect.website/docs/requirements-management/layers).
- [Effect UI Documentation](https://ui.effect.website/) — Interactive walkthrough and [Effect UI overview](https://ui.effect.website/article.md) (`Html.component`, `UiSchema.TaggedEnum`, `Command`, `Mount`, `Story`/`HtmlScene`).
- [Effect GitHub Repository](https://github.com/Effect-TS/effect) — Effect v4 source & release notes.
- [ProseMirror Guide](https://prosemirror.net/docs/guide/) — Document schema, transactions, plugins, and NodeViews used inside `src/client/editor/`.
- [GPUI](https://www.gpui.rs/) & [prosemirror-rs](https://github.com/EC-9624/prosemirror-rs) — GPU-accelerated Rust UI framework and Rust ProseMirror port powering `native/`.

---

## License

[MIT](LICENSE)
