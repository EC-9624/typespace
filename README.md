# Typespace

> **Beta (`0.1.0-beta.1`)**: Typespace is under active beta development across its web, server, and native desktop clients.

A minimalist, modular WYSIWYG personal memo and productivity workspace organized as a multi-client monorepo — available as a **web app** in [`apps/web/`](apps/web/) built with **Effect 4.2** (`effect/ui`), **Vanilla ProseMirror**, **Tailwind CSS**, and **Bun** (with an optional SQLite server in [`apps/server/`](apps/server/)), plus a **native desktop app** in [`apps/native/`](apps/native/) built with **Rust**, **GPUI**, and **[prosemirror-rs](https://github.com/EC-9624/prosemirror-rs)** sharing the same design system, reusable UI libraries ([`packages/ui/`](packages/ui/) for web and [`crates/typespace-ui/`](crates/typespace-ui/) for GPUI), canonical [`contracts/`](contracts/) (including cross-client [`parity-fixtures.json`](contracts/parity-fixtures.json)), and ProseMirror document schema from [`packages/shared/`](packages/shared/).

### Highlights
- **Canvas-first, zero static toolbar** — inline formatting lives in a floating selection bubble; blocks live behind `/`, Markdown shortcuts (`# `, `## `, `> `, `[] `, `---`, ```` ``` ````), and a hover-revealed `+` / `⋮⋮` gutter.
- **Modular blocks** — paragraphs, headings, interactive checklists, callouts, pull quotes, code blocks, dividers, and resizable image blocks (paste, drag-and-drop, file upload, or URL) driven by a shared declarative `BLOCK_REGISTRY` (`contracts/block-registry.json`) with drag-to-reorder and a vertical `Turn into` menu.
- **Filesystem-like navigation & Directory View** — arbitrarily nested directories (`parentId`) with tree guides, split sidebar clicks (chevron toggles expand/collapse; folder row opens a calm List/Grid **Directory View** with `+ New Note`, `+ New Folder`, and subfolder drag-and-drop), root `Workspace` entry, clickable full-path breadcrumbs, `⌘K` quick search palette, silent-on-idle save indicator, Light (*Warm Alabaster*) / Dark (*Soft Obsidian*) themes, Markdown export, and instant delete with Undo toast.
- **Extensible view & file-type architecture** — `WorkspaceView` router (`Directory` | `File`) and `FileKind` / `FILE_TYPE_REGISTRY` (`"note"` today, ready for future `canvas` or `database` file types) persisted end-to-end across SQLite, sync, and both clients.
- **Local-first by default, live multi-client sync when connected** — zero backend required in the browser (`localStorage`) or native app (atomic `workspace.json`), with a swappable Effect `Layer` (web) and `SyncConfig` (native) for a shared Bun + Drizzle/SQLite server with live cross-client SSE sync.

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
| **Full check gate** | `bun run check` | Contract drift check + Oxlint (`anti-slop` + style rules) + `tsc --noEmit` + `effect-tsgo diagnostics` + Vitest suite |
| **Contracts** | `bun run contracts:generate` / `bun run contracts:check` | Regenerate or verify `contracts/{openapi,prosemirror-schema,design-tokens,block-registry}.json`, `packages/ui/src/styles/tokens.css`, and `crates/typespace-ui/src/{theme_tokens,icons_generated}.rs` |
| **Production build** | `bun run build` | Bundles client into `dist/` (can be served by setting `STATIC_DIR=dist`) |

Optional server environment variables (`apps/server/src/index.ts`):
- `PORT` (default `3001`)
- `DATABASE_PATH` (omit for in-memory repo; set a `.db` path for SQLite)
- `MEDIA_DIR` (default `data/media`)
- `CORS_ORIGINS` (comma-separated origins; defaults to localhost dev/server origins)
- `API_TOKEN` (when set, requires `Authorization: Bearer <token>` on `/api/*`)
- `STATIC_DIR` (when set, serves built SPA files and `index.html` fallback)

### Native Desktop App (Rust + GPUI + `prosemirror-rs`)

Requires Rust (root [`rust-toolchain.toml`](rust-toolchain.toml) pins `1.100.0` via `rustup`). The root Cargo workspace includes [`crates/typespace-ui/`](crates/typespace-ui/) (encapsulated GPUI `RenderOnce` components, tokens, icons, and `TextInput`) and [`apps/native/`](apps/native/) (`typespace-gpui`).

```bash
cargo run -p typespace-gpui                                     # Launch the GPU-accelerated desktop app
cargo test --workspace --locked --offline                       # Run typespace-ui + native unit & parity tests
cargo clippy --workspace --all-targets --locked --offline
```

Workspace data (`workspace.json`) and imported images persist locally under your OS app data directory (`~/Library/Application Support/TypespaceGPUI/` on macOS, `~/.config/typespace-gpui/` on Linux).

#### Connecting Native Desktop to the Shared Server

By default `apps/native` runs in local-only mode. To sync with a running `apps/server` instance (with live cross-client SSE updates alongside the web app), pass environment variables or create `config.json` in your OS app data directory:

```bash
TYPESPACE_API_URL=http://127.0.0.1:3001 cargo run -p typespace-gpui
# Optional: TYPESPACE_API_TOKEN=secret TYPESPACE_WORKSPACE_ID=00000000-0000-4000-8000-000000000001
```

Or persist settings in `<app_data_dir>/config.json` (environment variables override file values):

```json
{
  "api_url": "http://127.0.0.1:3001",
  "api_token": null,
  "workspace_id": "00000000-0000-4000-8000-000000000001"
}
```

When remote sync is enabled, the native app writes an immediate local `workspace.json` crash buffer, uploads pasted/imported images via the 3-step media pipeline (`presign` → binary `PUT` → `confirm`) while caching assets under `<app_data_dir>/media-cache/`, and subscribes to `GET /api/workspaces/:wsId/events` (SSE) using `x-typespace-client-id` to ignore its own echoes and pull remote edits automatically.

---

## Effect in 5 Minutes (For Non-Effect Developers)

New to Effect? See the official [Effect Docs](https://effect.website/docs) and [Effect UI Docs](https://ui.effect.website/). If you are coming from React, Redux, or Express, every Effect concept in this codebase maps directly to a familiar idea:

| Effect Concept | Familiar Equivalent | How Typespace Uses It |
| :--- | :--- | :--- |
| **`Effect<A, E, R>`** | A lazy `Promise<A>` that also declares its errors (`E`) and dependencies (`R`) | Nothing runs until `Effect.runFork` ([main.ts](apps/web/src/main.ts)) or `HttpRouter.toWebHandler` ([server/index.ts](apps/server/src/index.ts)) executes it. |
| **`Effect.gen` + `yield*`** | `async`/`await` + dependency lookup + typed error propagation | Replaces nested `.then()` and untyped `try`/`catch`. |
| **`Context.Service`** | TypeScript interface for DI ("what I need") | `WorkspaceSyncService`, `WorkspaceEventsClient`, `EditorEngineService`, `ServerRepoService`, `WorkspaceEventsService`, `MediaService`. |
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
  Web Client (apps/web/)                         Native Desktop (apps/native/)
  ┌────────────────────────────────────────┐     ┌──────────────────────────────────────┐
  │ effect/ui Shell (AppShell)             │     │ GPUI Shell + prosemirror-rs          │
  │  AppModel ──▶ view ──▶ DOM             │     │  WorkspaceSync (LocalSync / HttpSync)│
  │  WorkspaceSyncService (local / HTTP)   │     │  workspace.json crash buffer         │
  │  WorkspaceEventsClient (SSE stream)    │     │  MediaClient + local media-cache/    │
  │  EditorEngineService (ProseMirror)     │     │  SSE subscriber (events.rs)          │
  └──────────────────┬─────────────────────┘     └──────────────────┬───────────────────┘
                     │ HttpApi + x-typespace-client-id + SSE        │ HTTP/1.1 + SSE
                     └──────────────────────┬───────────────────────┘
                                            ▼
  Bun Server (apps/server/src/index.ts → apps/server/src/http/router.ts)
  • CORS + optional Bearer Auth + HttpApiBuilder + MediaBinaryRoutes + WorkspaceEventsRoutes
  • ServerRepoService (Drizzle/bun:sqlite or InMemory)
  • WorkspaceEventsService (PubSub → GET /api/workspaces/:wsId/events SSE frames)
  • MediaService (magic-byte checks, confirm verification, orphan sweep)
```

---

## How to Add Things (Cookbook)

1. **Add a UI action or button**
   - Add a tag to the component's `UiSchema.TaggedEnum` (e.g. `HeaderMessage` in [header.ts](apps/web/src/ui/features/header/header.ts)).
   - Handle that tag in `update` (return `$.evolve(...)`, `.emit(...)`, or `.run(...)`).
   - Emit it from `.on("click", () => HeaderMessage.YourTag())` in `view`.
2. **Add a ProseMirror command or block**
   - Add the block schema and registry entry to [document.ts](packages/shared/src/domain/document.ts), [prosemirror-spec.ts](packages/shared/src/domain/prosemirror-spec.ts), [block-registry.ts](packages/shared/src/domain/block-registry.ts), and [schema.ts](apps/web/src/editor/schema.ts), then run `bun run contracts:generate`.
   - Add an `EditorAction` case in [contract.ts](apps/web/src/editor/contract.ts) and implement the pure transaction in `apps/web/src/editor/commands/`.
3. **Add a new file type or top-level workspace view**
   - Add a `FileKind` literal and descriptor in [file-kinds.ts](packages/shared/src/domain/file-kinds.ts) (and register its renderer in [view-registry.ts](apps/web/src/ui/views/view-registry.ts) / `apps/native/src/shell/mod.rs`), or add a case to `WorkspaceView` in [views.ts](packages/shared/src/domain/views.ts).
4. **Add a server endpoint**
   - Add request/response `Schema`s in [contracts.ts](packages/shared/src/api/contracts.ts) and declare the route in [typespace-api.ts](packages/shared/src/api/typespace-api.ts), then run `bun run contracts:generate`.
   - Implement the method on `ServerRepoService` (both Drizzle and InMemory) and bind the thin handler in `apps/server/src/features/`. The frontend `TypespaceApiClient` picks up the new typed endpoint automatically.
5. **Add a test**
   - Pure logic → plain `it(...)`
   - Effect services / timers → `it.effect(...)` with explicit `Layer`s and `TestClock`
   - Component state machine → `Story.make(...)` ([app-shell.test.ts](apps/web/src/ui/shell/app-shell.test.ts))
   - Single UI component DOM + events → `HtmlScene.make(...)` ([header.test.ts](apps/web/src/ui/features/header/header.test.ts))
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
- [ProseMirror Guide](https://prosemirror.net/docs/guide/) — Document schema, transactions, plugins, and NodeViews used inside `apps/web/src/editor/`.
- [GPUI](https://www.gpui.rs/) & [prosemirror-rs](https://github.com/EC-9624/prosemirror-rs) — GPU-accelerated Rust UI framework and Rust ProseMirror port powering `apps/native/`.

---

## License

[MIT](LICENSE)
