# Typespace — Full-Stack System Design & Database Architecture

> [!NOTE]
> **Status (`0.1.0-beta.1`) & Unified Stack**: Typespace is currently in **beta** as a multi-client monorepo. **Effect 4.2** (`effect@4.2.0`) powers the web app (`apps/web/`, `effect/ui` + Vanilla ProseMirror island), web UI library (`packages/ui/`), and server (`apps/server/`, `effect/http-api` + SQLite `bun:sqlite` + Drizzle), while **Rust + GPUI + `prosemirror-rs`** powers the native UI crate (`crates/typespace-ui/`) and native desktop app (`apps/native/`). Both clients share schemas, design tokens, icons, and behavioral parity fixtures from `packages/shared/` and `contracts/`. Zero React, zero TipTap.

---

## 1. End-to-End System Topology

```mermaid
flowchart TB
    subgraph WebClient["Web Client (Vite + effect/ui + Vanilla ProseMirror Island)"]
      SHELL["2-Zone effect/ui Shell<br/>(Sidebar · Header · Canvas · Popovers)"]
      PM["EditorEngine Service<br/>(Vanilla ProseMirror Island in Custom Element)"]
      BUF["WorkspaceSync & Events Client<br/>(localStorage buffer · HttpApi · SSE)"]
      SHELL <-->|"Stream<EditorEvent> / Command"| PM
      SHELL <--> BUF
    end

    subgraph NativeClient["Native Desktop Client (Rust + GPUI + prosemirror-rs)"]
      NSHELL["GPUI Shell & ProseEditor<br/>(Sidebar · Header · Canvas · Search)"]
      NSYNC["HttpSync & SSE Subscriber<br/>(workspace.json crash buffer · media-cache/)"]
      NSHELL <--> NSYNC
    end

    subgraph Server["Effect 4.2 Backend (Bun + effect/http-api)"]
      API["Schema-First HttpApi Router<br/>(Auto-Typed Client + OpenAPI)"]
      SSE["WorkspaceEventsService & SSE Route<br/>(PubSub · GET /api/workspaces/:wsId/events)"]
      PAGESVC["Page & Folder Repository<br/>(Optimistic Lock · Soft Delete)"]
      MEDIASVC["Media Upload Service<br/>(MIME & Size Validation · Binary Serving)"]
      API --> PAGESVC
      API --> MEDIASVC
      API -->|"WorkspaceChangeEvent"| SSE
    end

    subgraph Data["Persistence Tier"]
      PG[("SQLite (bun:sqlite + Drizzle)<br/>(JSON text + integer timestamps)")]
      OBJ[("Media Storage<br/>(Local disk / In-memory)")]
    end

    BUF -->|"HttpApi + x-typespace-client-id"| API
    BUF -->|"PUT /api/media/upload/:id"| MEDIASVC
    SSE -.->|"SSE workspace_change"| BUF
    NSYNC -->|"HTTP/1.1 + x-typespace-client-id"| API
    NSYNC -->|"PUT /api/media/upload/:id"| MEDIASVC
    SSE -.->|"SSE workspace_change"| NSYNC
    PAGESVC --> PG
    MEDIASVC --> OBJ
```

---

## 2. Database Schema (SQLite via `bun:sqlite` + Drizzle)

### Design Decisions Baked Into the Schema
1. **Soft Deletes (`deleted_at`) & Nested Reparenting**: Supports our minimalist **Undo Toast** (`POST /api/pages/:id/restore`) and safe nested folder deletion (atomically reparents both direct child folders and direct child pages to the deleted folder's `parent_id`, with cycle protection via `canMoveFolderInto`).
2. **Optimistic Concurrency Control (`draft_version`)**: Every autosave sends `expectedVersion`. SQLite enforces `WHERE id = $1 AND draft_version = $2` so two open browser tabs never silently clobber each other.
3. **Extensible File Kinds (`kind`) + Canonical ProseMirror JSON + Plain-Text Projection**: `pages.kind` (`'note'` default via migration `003_file_kind.sql`) prepares the workspace for future non-prose file types (`canvas`, `database`) while storing strict ProseMirror JSON (`TypespaceDoc`) and `plain_text` for search and Markdown copy.

### Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ WORKSPACES : owns
    WORKSPACES ||--o{ FOLDERS : contains
    WORKSPACES ||--o{ PAGES : contains
    FOLDERS ||--o{ FOLDERS : nests
    FOLDERS ||--o{ PAGES : groups
    WORKSPACES ||--o{ MEDIA_ASSETS : owns

    USERS {
      text id PK
      text email UK
      text display_name
      integer created_at "timestamp_ms"
    }

    WORKSPACES {
      text id PK
      text owner_id FK
      text name
      text default_theme "light | dark"
      integer created_at "timestamp_ms"
    }

    FOLDERS {
      text id PK
      text workspace_id FK
      text parent_id FK "nullable (root directory)"
      text name
      integer sort_order
      integer is_open "boolean (0 | 1)"
      integer deleted_at "nullable timestamp_ms"
      integer updated_at "timestamp_ms"
    }

    PAGES {
      text id PK
      text workspace_id FK
      text folder_id FK "nullable (root note)"
      text kind "file kind ('note' default)"
      text title
      integer sort_order "sidebar display order"
      text draft_doc "ProseMirror JSON AST"
      integer draft_version "optimistic lock counter"
      text plain_text "extracted prose for search"
      integer updated_at "timestamp_ms"
      integer deleted_at "nullable timestamp_ms (soft delete)"
    }

    MEDIA_ASSETS {
      text id PK
      text workspace_id FK
      text page_id "nullable"
      text storage_key UK
      text public_url
      text mime_type
      integer byte_size
      integer width
      integer height
      text status "pending | ready | orphaned"
      integer created_at "timestamp_ms"
    }
```

### Critical Indexes & Constraints
- **Sidebar Tree Fetch**: `CREATE INDEX pages_ws_folder_idx ON pages (workspace_id, folder_id, updated_at DESC) WHERE deleted_at IS NULL;`
- **Sidebar Page Ordering**: `CREATE INDEX pages_ws_sort_idx ON pages (workspace_id, sort_order, updated_at) WHERE deleted_at IS NULL;`
- **Orphaned Media Cleanup**: `CREATE INDEX media_pending_idx ON media_assets (status, created_at) WHERE status IN ('pending', 'orphaned');`

---

## 3. Effect `HttpApi` Contract & Live SSE Stream (Shared Schema, Zero Drift)

Because Effect 4.2 ships schema-first `HttpApi`, the backend route definitions automatically generate the frontend `HttpApiClient` and deterministic cross-client contract artifacts (`contracts/openapi.json`, `contracts/prosemirror-schema.json`, `contracts/design-tokens.json`, `contracts/block-registry.json`, `packages/ui/src/styles/tokens.css`, and `crates/typespace-ui/src/{theme_tokens,icons_generated}.rs`, regenerated with `bun run contracts:generate` and enforced in CI via `bun run contracts:check`). Behavioral parity across TypeScript and Rust (Markdown export, plain-text extraction, seed workspace, and nested `filesystemTree` invariants) is locked down by `contracts/parity-fixtures.json` and asserted in both Vitest (`packages/shared/src/domain/parity.test.ts`) and Cargo tests (`apps/native/src/schema.rs`). If a field changes in a request or response `Schema`, TypeScript compilation and contract checks catch drift immediately.

| Endpoint | Request / Behavior | Response / Typed Errors |
| :--- | :--- | :--- |
| `GET /api/workspaces/:wsId/tree` | Loads folders + lightweight page metadata (omits `draft_doc` JSON for fast initial paint) | `{ folders, pages }` |
| `GET /api/workspaces/:wsId/events` | Server-Sent Events (SSE) stream protected by optional Bearer auth; emits `event: connected`, `event: workspace_change` (`WorkspaceChangeEvent` JSON), and periodic `: keepalive` comments (25s) | `text/event-stream; charset=utf-8` |
| `GET /api/pages/:id` | Loads full page including `draft_doc` & `draft_version` | `PageRecord` \| `PageNotFoundError` |
| `POST /api/pages` | Creates new page in optional `folderId` with optional `kind` (defaults to `"note"`; attaches optional `x-typespace-client-id`) | `PageRecord` |
| `PATCH /api/pages/:id` | Debounced autosave (`expectedVersion`, optional `folderId`, `title`, `sortOrder`, `draftDoc`) | `{ id, draftVersion, updatedAt }` \| `VersionConflictError (409)` |
| `DELETE /api/pages/:id` | Sets `deleted_at = NOW()` (soft delete) | `{ id, deletedAt }` |
| `POST /api/pages/:id/restore` | Clears `deleted_at` (powers Undo Toast) | `PageMeta` |
| `POST /api/folders` / `PATCH` / `DELETE` | Create nested folder (`parentId`), rename, toggle open, reorder, move (`parentId`, cycle-guarded), or delete folder (deleting a folder atomically reparents direct child folders & pages to the deleted folder's `parent_id`) | `FolderRecord` \| `FolderNotFoundError` |
| `POST /api/media/presign` | Validates MIME (`image/jpeg, png, webp, avif, gif`) & `byteSize <= 10MB`, inserts asset, returns upload/public URL | `{ assetId, storageKey, uploadUrl, publicUrl }` \| `InvalidMediaError` |
| `PUT /api/media/upload/:id` | Validates image magic bytes & size, writes binary object | `204 No Content` |
| `POST /api/media/:id/confirm` | Verifies uploaded payload exists, marks `ready` (unconfirmed assets are rejected by `GET /media/*` and swept by orphan cleanup) | `MediaAssetRecord` \| `InvalidMediaError` |
| `GET /media/:wsId/:filename` | Serves confirmed (`ready`) stored binary image | Binary image response |

---

## 4. Core Runtime Flows

### A. Autosave with Optimistic Locking & Crash Safety

```mermaid
sequenceDiagram
    participant User
    participant PM as ProseMirror Island
    participant UI as effect/ui Editor
    participant IDB as Local Crash Buffer
    participant API as Effect HttpApi
    participant PG as SQLite (Drizzle)

    User->>PM: Types / Drags block / Resizes image
    PM->>UI: Stream Event: DocChanged(json)
    UI->>IDB: Immediate write (crash-safe local copy)
    UI->>UI: ScheduleDebouncedSave (600ms quiet debounce, auto-cancels prior)
    UI->>API: PATCH /api/pages/:id (expectedVersion: 14, draftDoc)
    API->>PG: UPDATE pages SET draft_doc=$1, draft_version=15 WHERE id=$2 AND draft_version=14
    alt Version matches
      PG-->>API: 1 row updated (draft_version = 15)
      API-->>UI: 200 OK { draftVersion: 15 }
      UI->>IDB: Clear dirty flag (transient Saved confirmation)
    else Another tab saved version 15 first
      PG-->>API: 0 rows updated
      API-->>UI: 409 VersionConflictError { serverVersion, serverDoc }
      UI->>User: Quiet conflict banner (Reload latest / Keep local copy)
    end
```

### B. Direct Image Upload & Native Media Cache
1. User inserts `/image` or drops/picks a file in the image node view Pill (web) or pastes/imports an image (native).
2. Both web (`ClientMediaService`) and native (`MediaClient`) run the 3-step pipeline: `POST /api/media/presign` → binary `PUT /api/media/upload/:id` (with server magic-byte validation) → `POST /api/media/:id/confirm`.
3. On native desktop, uploaded and remotely fetched `/media/...` images are also written to `<app_data_dir>/media-cache/` with in-flight download deduplication and offline local-storage fallback.

### C. Live Cross-Client SSE Sync
1. Every client generates a per-session `clientId` and sends it in the `x-typespace-client-id` request header on mutations.
2. After any successful page (`page_created`, `page_saved`, `page_deleted`, `page_restored`) or folder (`folder_created`, `folder_updated`, `folder_deleted`) mutation, `apps/server` publishes a `WorkspaceChangeEvent` (`{ type, workspaceId, entityId, version, clientId, timestamp }`) to `WorkspaceEventsService` (backed by an Effect `PubSub`).
3. Connected clients subscribe to `GET /api/workspaces/:wsId/events` (with optional `Authorization: Bearer <token>` and `idleTimeout: 0` on `Bun.serve`). The server subscribes eagerly before emitting `event: connected`, streams matching `event: workspace_change` frames, and sends `: keepalive` comments every 25 seconds.
4. Both web (`WorkspaceEventsClient`) and native (`sync/events.rs`) ignore events matching their own `clientId`, refresh the workspace immediately when idle, defer remote refreshes while local debounced edits or saves are in flight (preserving optimistic-lock `409` conflict handling), and run a catch-up refresh after reconnecting with bounded exponential backoff. Header connection chrome stays silent while connected or in local mode and calmly surfaces `Reconnecting…` / `Offline` only when disconnected.

---

## 5. Swappable Effect `Layer` Strategy & Native Sync Config

Because web UI `Command`s and `Subscription`s depend only on Effect `Context.Service` interfaces (`WorkspaceSyncService`, `WorkspaceEventsClient`, `ClientMediaService`, `EditorEngineService`), the web app works locally on Day 1 and swaps in HTTP + SQLite + SSE sync by composing `Layer`s in `apps/web/src/main.ts`:

```text
Day 1 (Local-First / Zero Infra):
  AppLayer = LocalWorkspaceSync + NoopWorkspaceEvents + LocalMediaClient + EditorEngineBrowserLayer

Day 2 (Full-Stack SQLite Server + Live SSE):
  AppLayer = HttpWorkspaceSync  + HttpWorkspaceEvents + HttpMediaClient  + EditorEngineBrowserLayer

CI / Automated Tests (Browser-Free):
  TestLayer = InMemoryWorkspaceStorage + TestWorkspaceEvents + MockMediaClient + EditorEngineHeadlessLayer
```

On **Native Desktop (`apps/native/`)**, `SyncConfig` (`src/config.rs`) reads `<app_data_dir>/config.json` overlaid with `TYPESPACE_API_URL`, `TYPESPACE_API_TOKEN`, and `TYPESPACE_WORKSPACE_ID` (defaulting to `00000000-0000-4000-8000-000000000001`). When `api_url` is unset, `apps/native` uses `LocalSync` (`workspace.json`) silently; when set, it switches to `HttpSync` (backed by the local `workspace.json` crash buffer), `MediaClient` (`media-cache/`), and the background SSE subscriber.

---

## 6. Workspace Layout

```text
typespace/
├── DESIGN.md                         # Canonical Typespace Design System
├── Cargo.toml                        # Root Cargo workspace (crates/typespace-ui + apps/native)
├── Cargo.lock                        # Shared Rust lockfile for offline --locked builds
├── rust-toolchain.toml               # Pinned Rust 1.100.0 toolchain
├── package.json                      # Root Bun workspace (v0.1.0-beta.1) + root scripts
├── tsconfig.json                     # strict: true, exactOptionalPropertyTypes: true
├── contracts/                        # Cross-client contracts & behavioral parity fixtures
│   ├── openapi.json                  # OpenAPI 3.1 spec from TypespaceApi
│   ├── prosemirror-schema.json       # Canonical ProseMirror node/mark spec (shared by web & native)
│   ├── design-tokens.json            # Canonical Warm Alabaster / Soft Obsidian tokens
│   ├── block-registry.json           # Canonical editor block descriptors (slash & turn-into menus)
│   └── parity-fixtures.json          # Deterministic Markdown/plain-text/seed/filesystemTree fixtures verified in TS & Rust
├── scripts/
│   └── generate-contracts.ts         # Generator & drift checker (contracts:generate / contracts:check)
├── packages/
│   ├── shared/                       # @typespace/shared — 100% Pure Effect + Schema, tokens & icon paths (zero DOM/SQL)
│   │   ├── package.json
│   │   └── src/
│   │       ├── design/tokens.ts      # Canonical design tokens source of truth
│   │       ├── domain/
│   │       │   ├── document.ts       # TypespaceDoc, Block schemas, Folder (parentId), Page (kind), seeds
│   │       │   ├── file-kinds.ts     # Extensible FileKind & FILE_TYPE_REGISTRY ('note' -> future canvas/database)
│   │       │   ├── views.ts          # Extensible WorkspaceView (Directory | File) & DirectoryLayout (list | grid)
│   │       │   ├── filesystem.ts     # Recursive ancestors, breadcrumbs, cycle-safe moves, delete reparenting, tree flatten
│   │       │   ├── block-registry.ts # Declarative BLOCK_REGISTRY & filterBlockRegistry
│   │       │   ├── prosemirror-spec.ts # Canonical framework-agnostic ProseMirror node & mark spec
│   │       │   ├── workspace.ts      # WorkspaceSyncService & domain errors
│   │       │   ├── export.ts         # Pure TypespaceDoc -> Markdown exporter
│   │       │   └── parity.test.ts    # Verifies contracts/parity-fixtures.json in TS
│   │       ├── api/
│   │       │   ├── contracts.ts      # Shared DTOs (WorkspaceTree, PageRecord, SavePageInput, ...)
│   │       │   └── typespace-api.ts  # Shared client-safe HttpApi contract
│   │       └── icons/icon-paths.ts   # Pure SVG path definitions shared by UI & NodeViews
│   └── ui/                           # @typespace/ui — Reusable effect/ui primitives, icons, a11y mounts & CSS tokens
│       ├── package.json              # Direct leaf exports (zero barrels, zero apps/* imports)
│       └── src/
│           ├── button.ts / icon-button.ts / popover.ts / floating-pill.ts / status-pill.ts / modal-shell.ts
│           ├── icons.ts              # Declarative 14px SVG stroke icon registry
│           ├── a11y-mount.ts         # Reusable focus/trap/menu/toolbar a11y mounts
│           └── styles/tokens.css     # Generated Typespace Light/Dark CSS tokens
├── crates/
│   └── typespace-ui/                 # typespace-ui — Standalone GPUI component library (zero apps/* deps)
│       ├── Cargo.toml
│       └── src/
│           ├── lib.rs                # Public exports for tokens, icons, TextInput & RenderOnce primitives
│           ├── theme.rs / theme_tokens.rs # Warm Alabaster / Soft Obsidian palette & generated GPUI tokens
│           ├── icons.rs / icons_generated.rs # Generated Lucide SVG icon atlas
│           ├── text_input.rs         # Reusable single-line IME/selection GPUI TextInput
│           └── button.rs / icon_button.rs / popover.rs / floating_pill.rs / status_pill.rs / modal_shell.rs
└── apps/
    ├── native/                       # typespace-gpui — Native Rust desktop app (GPUI + prosemirror-rs, v0.1.0-beta.1)
    │   ├── Cargo.toml                # Consumes typespace-ui, GPUI, gpui_platform, prosemirror-rs
    │   └── src/
    │       ├── main.rs               # GPUI window bootstrap & keyboard bindings
    │       ├── config.rs             # SyncConfig (config.json + TYPESPACE_API_* env overlay)
    │       ├── schema.rs             # Embeds contracts/prosemirror-schema.json & verifies parity-fixtures.json
    │       ├── workspace.rs          # Pure WorkspaceData, onboarding seeds & atomic JSON persistence
    │       ├── sync/                 # LocalSync, HttpSync, HTTP/1.1 transport, MediaClient, SSE events
    │       ├── editor/               # ProseEditor, commands, overlays, image_view, media
    │       └── shell/                # App shell, recursive sidebar, List/Grid directory_view, clickable header breadcrumbs, search palette
    ├── web/                          # @typespace/web — Vite + effect/ui + Vanilla ProseMirror SPA
    │   ├── package.json
    │   ├── index.html
    │   └── src/
    │       ├── main.ts               # Frontend entry point mounting AppShell
    │       ├── styles/app.css        # Memo canvas, ProseMirror styles & @source for packages/ui/src
    │       ├── services/             # Swappable Frontend Effect Services & Layers
    │       │   ├── api-client.ts     # Typed HttpApiClient + x-typespace-client-id & Bearer headers
    │       │   ├── local-storage-workspace.ts # Day 1 zero-infra localStorage persistence
    │       │   ├── workspace-sync.ts # HttpApi sync layer + localStorage buffer + conflict handling
    │       │   ├── workspace-events.ts # WorkspaceEventsClient (SSE stream, echo filter, backoff)
    │       │   └── media-client.ts   # ClientMediaService (presign + binary upload)
    │       ├── editor/               # Isolated Vanilla ProseMirror Island (zero ui/ imports)
    │       │   ├── schema.ts         # ProseMirror Schema derived from @typespace/shared/domain/prosemirror-spec
    │       │   ├── contract.ts       # EditorEngineService tag, EditorAction & EditorEvent unions
    │       │   ├── commands/         # mark-commands, media-commands, block-commands
    │       │   ├── plugins.ts        # Input rules (#, >, [], ---, ```), slash trigger, keymap
    │       │   ├── drag-drop.ts      # Block drag/drop reordering plugin
    │       │   ├── node-views/       # dom-icons, shared, checklist-view, image-view
    │       │   ├── engine-browser.ts # Scoped browserLayer EditorView engine
    │       │   └── engine-headless.ts # Deterministic headless testLayer engine
    │       └── ui/                   # Pure effect/ui + effect/ui/html Features (consuming @typespace/ui)
    │           ├── mount/            # editor-mount.ts, a11y-mount.ts, theme-mount.ts DOM bridges
    │           ├── views/            # Extensible view-registry.ts (FILE_RENDERER_REGISTRY) & List/Grid directory-view.ts
    │           ├── features/         # Stateful Html.component features
    │           │   ├── sidebar/      # sidebar.ts, sidebar-view.ts (Recursive tree, split folder click, nested DnD, ContextMenu, Theme)
    │           │   ├── header/       # Scroll-reactive bar, clickable full-path Breadcrumbs, collapsed Search fallback, transient save status
    │           │   ├── editor-overlays/ # Selection Bubble, Slash Picker, Block Gutter & Action Menu
    │           │   ├── search-palette/ # Workspace quick search palette (Cmd+K)
    │           │   └── undo-toast/   # Timed undo notification toast
    │           └── shell/            # app-model.ts, shortcuts.ts, app-shell.ts & app-shell-view.ts
    └── server/                       # @typespace/server — Effect 4.2 Backend (HttpApi + Drizzle/bun:sqlite)
        ├── package.json
        └── src/
            ├── index.ts              # Bun entrypoint
            ├── services.ts           # ServerRepoService & MediaService interfaces
            ├── db/
            │   ├── client.ts         # bun:sqlite + Drizzle client layer (WAL, busy_timeout, user_version migrations)
            │   ├── schema.ts         # Drizzle sqliteTable schema (snake_case)
            │   └── migrations/       # 001_init.sql, 002_page_sort_order.sql, 003_file_kind.sql
            ├── features/             # Vertical feature slices
            │   ├── workspaces/       # handler.ts, events-service.ts (PubSub), events-routes.ts (SSE)
            │   ├── pages/handler.ts
            │   ├── folders/handler.ts
            │   └── media/            # handler.ts, media-service.ts
            ├── http/router.ts        # Combined HttpApi + raw media binary + SSE router
            └── repos/                # repo-helpers.ts, drizzle-{pages,folders,server-repo}.ts, in-memory-server-repo.ts, server-repo.contract.ts
```

---

## 7. Future Work & Scaling Path

### Page Revision History (Deferred)
Today, `pages.draft_version` is strictly an optimistic-locking counter and each save overwrites `pages.draft_doc` in place. When adding version history later:
- Add a `page_revisions (id, page_id, draft_version, title, doc_json, created_at)` table rather than inserting a snapshot on every autosave.
- Capture snapshots **throttled** (e.g., on idle boundaries, every N minutes of active editing, or before destructive/conflict operations) with bounded retention per page.
- Optionally decouple the local crash buffer (immediate write) from the 600ms HTTP debounce if offline crash-window protection under 600ms becomes important.

### Real-Time Collaboration (Deferred)
If you later add multi-user live editing:
- Keep `pages` and `folders` schema unchanged.
- Add a lightweight `page_yjs_updates (page_id, seq, update bytea)` table and a dedicated **Effect WebSocket Sync Service** (`y-prosemirror` inside `engine-browser.ts`).
- `draft_doc` becomes a periodic materialized projection of the Yjs doc so search and Markdown copy continue working untouched.
