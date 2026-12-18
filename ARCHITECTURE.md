# Typespace — Full-Stack System Design & Database Architecture

> [!NOTE]
> **Status (`0.1.0-beta.1`) & Unified Stack**: Typespace is currently in **beta** as a single full-stack Bun + TypeScript package. **Effect 4.2** (`effect@4.2.0`) powers the shared domain & API contract (`src/shared/`), the web app (`src/web/`, `effect/ui` + Vanilla ProseMirror island + Tailwind CSS), and the server (`src/server/`, `effect/http-api` + Drizzle + `bun:sqlite`). Zero React, zero TipTap. (The paused Rust/GPUI desktop prototype is preserved on the local `archive/native-gpui` branch.)

---

## 1. End-to-End System Topology

```mermaid
flowchart TB
    subgraph WebClient["Web Client (Vite + effect/ui + Vanilla ProseMirror Island)"]
      SHELL["2-Zone effect/ui Shell<br/>(Sidebar · Header · Canvas · Directory View · Popovers)"]
      PM["EditorEngine Service<br/>(Vanilla ProseMirror Island via MountProseMirror)"]
      BUF["WorkspaceSync & Events Client<br/>(localStorage buffer · HttpApi · SSE)"]
      SHELL <-->|"Stream<EditorEvent> / Command"| PM
      SHELL <--> BUF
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
      PG[("SQLite (bun:sqlite + Drizzle)<br/>(:memory: default or DATABASE_PATH)")]
      OBJ[("Media Storage<br/>(Local disk / In-memory)")]
    end

    BUF -->|"HttpApi + x-typespace-client-id"| API
    BUF -->|"PUT /api/media/upload/:id"| MEDIASVC
    SSE -.->|"SSE workspace_change"| BUF
    PAGESVC --> PG
    MEDIASVC --> OBJ
```

---

## 2. Database Schema (SQLite via `bun:sqlite` + Drizzle)

### Design Decisions Baked Into the Schema
1. **Single Persistence Path (`:memory:` & Disk)**: `sqliteDbLayer(filename)` runs the exact same SQLite migrations (`001_init.sql` → `004_folder_indexes.sql`), foreign-key constraints, and Drizzle queries whether running against `:memory:` (default dev & tests) or a persisted WAL file (`DATABASE_PATH`). Brand-new databases seed the welcome workspace once inside a single atomic `IMMEDIATE` transaction (`INSERT OR IGNORE INTO workspaces` returning `changes > 0`); existing or upgraded databases are never overwritten.
2. **Soft Deletes (`deleted_at`) & Nested Reparenting**: Supports our minimalist **Undo Toast** (`POST /api/pages/:id/restore`) and safe nested folder deletion (atomically reparents both direct child folders and direct child pages to the deleted folder's `parent_id`, with cycle protection via `canMoveFolderInto`).
3. **Optimistic Concurrency Control (`draft_version`)**: Every autosave sends `expectedVersion`. SQLite enforces `WHERE id = $1 AND draft_version = $2` so two open browser tabs never silently clobber each other.
4. **Extensible File Kinds (`kind`) + Canonical ProseMirror JSON + Plain-Text Projection**: `pages.kind` (`'note'` default via migration `003_file_kind.sql`) prepares the workspace for future non-prose file types (`canvas`, `database`) while storing strict ProseMirror JSON (`TypespaceDoc`) and `plain_text` for search and Markdown copy.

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
- **Sidebar Page Ordering**: `CREATE INDEX pages_ws_sort_idx ON pages (workspace_id, sort_order ASC, updated_at DESC) WHERE deleted_at IS NULL;`
- **Folder Tree & Reparenting**: `CREATE INDEX folders_ws_sort_idx ON folders (workspace_id, sort_order ASC, updated_at ASC) WHERE deleted_at IS NULL;` and `CREATE INDEX folders_ws_parent_idx ON folders (workspace_id, parent_id) WHERE deleted_at IS NULL;`
- **Orphaned Media Cleanup**: `CREATE INDEX media_pending_idx ON media_assets (status, created_at) WHERE status IN ('pending', 'orphaned');`

---

## 3. Effect `HttpApi` Contract & Live SSE Stream (Shared Schema, Zero Drift)

Because Effect 4.2 ships schema-first `HttpApi`, the route definitions in `src/shared/api/typespace-api.ts` directly drive the server router (`src/server/http/router.ts`), the live OpenAPI 3.1 endpoint (`GET /api/openapi.json`), and the typed frontend `HttpApiClient` (`src/web/services/api-client.ts`). If a field changes in a request or response `Schema`, TypeScript catches any client/server mismatch immediately with zero codegen step.

| Endpoint | Request / Behavior | Response / Typed Errors |
| :--- | :--- | :--- |
| `GET /api/workspaces/:wsId/tree` | Loads folders + lightweight page metadata (omits `draft_doc` JSON for fast initial paint) | `{ folders, pages }` |
| `GET /api/workspaces/:wsId/events` | Server-Sent Events (SSE) stream protected by optional Bearer auth; emits `event: connected`, `event: workspace_change` (`WorkspaceChangeEvent` JSON), and periodic `: keepalive` comments (25s) | `text/event-stream; charset=utf-8` |
| `GET /api/pages/:id` | Loads full page including `draft_doc` & `draft_version` | `PageRecord` \| `PageNotFoundError` |
| `POST /api/pages` | Creates new page in optional `folderId` with optional `kind` (defaults to `"note"`; attaches optional `x-typespace-client-id`; workspace-scoped ID collision guard) | `PageRecord` \| `EntityConflictError (409)` |
| `PATCH /api/pages/:id` | Debounced autosave (`expectedVersion`, optional `folderId`, `title`, `sortOrder`, `draftDoc`) | `{ id, draftVersion, updatedAt }` \| `PageNotFoundError (404)` \| `FolderNotFoundError (404)` \| `VersionConflictError (409)` |
| `DELETE /api/pages/:id` | Sets `deleted_at = NOW()` (soft delete) | `{ id, deletedAt }` \| `PageNotFoundError (404)` |
| `POST /api/pages/:id/restore` | Clears `deleted_at` (resets invalid/deleted `folder_id` to `null`; powers Undo Toast) | `PageMeta` \| `PageNotFoundError (404)` |
| `POST /api/folders` / `PATCH` / `DELETE` | Create nested folder (`parentId`), rename, toggle open, reorder, move (`parentId`, cycle-guarded), or delete folder (atomically reparents direct child folders & pages to deleted folder's `parent_id`) | `FolderRecord` (`POST`/`PATCH`) \| `SoftDeleteResult` (`DELETE`) \| `FolderNotFoundError (404)` \| `EntityConflictError (409)` |
| `POST /api/media/presign` | Validates MIME (`image/jpeg, png, webp, avif, gif`) & `byteSize <= 10MB`, inserts asset, returns upload/public URL | `{ assetId, storageKey, uploadUrl, publicUrl }` \| `InvalidMediaError (400)` |
| `PUT /api/media/upload/:id` | Verifies asset is `pending`, enforces bounded 10MB body size (`413`), validates image magic bytes & updates `byte_size`, writes binary object | `204 No Content` |
| `POST /api/media/:id/confirm` | Verifies uploaded payload exists and status is not `orphaned`, marks `ready` (unconfirmed assets are rejected by `GET /media/*` and swept by orphan cleanup) | `MediaAssetRecord` \| `InvalidMediaError (400)` \| `MediaNotFoundError (404)` |
| `GET /media/:wsId/:filename` | Serves confirmed (`ready`) stored binary image (`Cache-Control: private` when `API_TOKEN` is set, `public` otherwise) | Binary image response |

---

## 4. Core Runtime Flows

### A. Autosave with Optimistic Locking & Crash Safety

```mermaid
sequenceDiagram
    participant User
    participant PM as ProseMirror Island
    participant UI as effect/ui Editor
    participant LS as localStorage Buffer
    participant API as Effect HttpApi
    participant PG as SQLite (Drizzle)

    User->>PM: Types / Drags block / Resizes image
    PM->>UI: Stream Event: DocChanged(doc, docId)
    UI->>UI: ScheduleDebouncedSave (600ms quiet debounce, auto-cancels prior)
    UI->>LS: Persist snapshot to localStorage buffer (inside WorkspaceSyncService.save)
    UI->>API: PATCH /api/pages/:id (expectedVersion: 14, draftDoc)
    API->>PG: UPDATE pages SET draft_doc=$1, draft_version=15 WHERE id=$2 AND draft_version=14
    alt Version matches
      PG-->>API: 1 row updated (draft_version = 15)
      API-->>UI: 200 OK { draftVersion: 15 }
      UI->>UI: Update pageVersions & show transient Saved confirmation
    else Another tab saved version 15 first
      PG-->>API: 0 rows updated
      API-->>UI: 409 VersionConflictError { serverVersion, serverDoc }
      UI->>User: Quiet conflict banner (Reload latest / Keep local copy)
    end
```

### B. Direct Image Upload
1. User inserts `/image` or drops/picks a file in the image node view Pill.
2. `ClientMediaService` (`src/web/services/media-client.ts`) runs the 3-step pipeline: `POST /api/media/presign` → binary `PUT /api/media/upload/:id` (with server magic-byte validation) → `POST /api/media/:id/confirm`.

### C. Live Cross-Tab SSE Sync
1. Each client session generates a per-session `clientId` and sends it in the `x-typespace-client-id` request header on mutations.
2. After any successful page (`page_created`, `page_saved`, `page_deleted`, `page_restored`) or folder (`folder_created`, `folder_updated`, `folder_deleted`) mutation, the server publishes a `WorkspaceChangeEvent` (`{ type, workspaceId, entityId, version, clientId, timestamp }`) to `WorkspaceEventsService` (backed by an Effect `PubSub`).
3. Connected clients subscribe to `GET /api/workspaces/:wsId/events` (with optional `Authorization: Bearer <token>` and `idleTimeout: 0` on `Bun.serve`). The server subscribes eagerly before emitting `event: connected`, streams matching `event: workspace_change` frames, and sends `: keepalive` comments every 25 seconds.
4. `WorkspaceEventsClient` ignores events matching its own `clientId`, refreshes the workspace immediately when idle, defers remote refreshes while local debounced edits or saves are in flight (preserving optimistic-lock `409` conflict handling), and runs a catch-up refresh after reconnecting with bounded exponential backoff. Header connection chrome stays silent while connected or in local mode and calmly surfaces `Reconnecting…` / `Offline` only when disconnected.

---

## 5. Swappable Effect `Layer` Strategy

Because web UI `Command`s and `Subscription`s depend only on Effect `Context.Service` interfaces (`WorkspaceSyncService`, `WorkspaceEventsClient`, `ClientMediaService`, `EditorEngineService`), the web app works locally on Day 1 and swaps in HTTP + SQLite + SSE sync by composing `Layer`s in `src/web/main.ts`:

```text
Day 1 (Local-First / Zero Infra):
  AppLayer = localWorkspaceSyncLayer.pipe(Layer.provide(LocalStorageWorkspaceLayer)) + noopWorkspaceEventsLayer + localMediaClientLayer + editorLayer(editorEngineBrowserLayer)

Day 2 (Full-Stack SQLite Server + Live SSE):
  AppLayer = httpWorkspaceSyncLayer + httpWorkspaceEventsLayer + httpMediaClientLayer + editorLayer(editorEngineBrowserLayer)

CI / Automated Tests (Browser-Free):
  TestLayer = localWorkspaceSyncLayer.pipe(Layer.provide(inMemoryWorkspaceStorageLayer())) + noopWorkspaceEventsLayer + localMediaClientLayer + editorLayer(editorEngineHeadlessLayer)
```

---

## 6. Project Layout

```text
typespace/
├── DESIGN.md                         # Canonical Typespace Design System
├── index.html                        # Vite SPA entry HTML
├── package.json                      # Single Bun package (v0.1.0-beta.1) + scripts
├── tsconfig.json                     # strict: true, exactOptionalPropertyTypes: true
├── vite.config.ts                    # Vite + Tailwind v4 + /api & /media dev proxy
├── vitest.config.ts                  # Vitest config (run via bun --bun vitest)
├── oxlint.config.ts                  # Oxlint + vendored anti-slop rules
└── src/
    ├── shared/                       # 100% Pure Effect + Schema & icon paths (zero DOM/ProseMirror/SQL)
    │   ├── icons.ts                  # Pure 14px SVG stroke path definitions shared by UI & NodeViews
    │   ├── domain/
    │   │   ├── document.ts           # TypespaceDoc, Block schemas, Folder (parentId), Page (kind), FileKind, DirectoryLayout, WorkspaceView, seeds
    │   │   ├── blocks.ts             # Declarative BLOCK_REGISTRY & filterBlockRegistry
    │   │   ├── filesystem.ts         # Recursive ancestors, breadcrumbs, cycle-safe moves, delete reparenting, tree flatten
    │   │   ├── url.ts                # Safe link/image URL validation & normalization
    │   │   ├── workspace.ts          # WorkspaceStorageService, WorkspaceSyncService & domain errors
    │   │   └── export.ts             # Pure TypespaceDoc -> Markdown exporter
    │   └── api/
    │       ├── contracts.ts          # Shared DTOs (WorkspaceTree, PageRecord, SavePageInput, WorkspaceChangeEvent, ...)
    │       └── typespace-api.ts      # Shared client-safe HttpApi contract
    ├── web/                          # Vite + effect/ui + Vanilla ProseMirror SPA
    │   ├── main.ts                   # Frontend entry point mounting AppShell
    │   ├── styles/
    │   │   ├── tokens.css            # Warm Alabaster / Soft Obsidian Light & Dark CSS custom properties
    │   │   └── app.css               # Memo canvas & ProseMirror styles
    │   ├── services/                 # Swappable Frontend Effect Services & Layers
    │   │   ├── api-client.ts         # Typed HttpApiClient + x-typespace-client-id & Bearer headers
    │   │   ├── local-storage-workspace.ts # Day 1 zero-infra localStorage persistence
    │   │   ├── workspace-sync.ts     # HttpApi sync layer + localStorage buffer + conflict handling
    │   │   ├── workspace-events.ts   # WorkspaceEventsClient (SSE stream, echo filter, backoff)
    │   │   ├── media-client.ts       # ClientMediaService (presign + binary upload)
    │   │   └── test-workspace-storage.ts # Test-only in-memory WorkspaceStorageService layer (excluded from coverage)
    │   ├── editor/                   # Isolated Vanilla ProseMirror Island (zero ui/ imports)
    │   │   ├── schema.ts             # Self-contained ProseMirror Schema matching TypespaceDoc
    │   │   ├── contract.ts           # Pure Schema EditorEngineService tag, EditorAction & EditorEvent unions (zero ProseMirror imports)
    │   │   ├── engine-core.ts        # Pure ProseMirror state, action & selection helpers
    │   │   ├── browser-geometry.ts   # Pure DOM overlay measurement & block-hover hit-testing
    │   │   ├── commands/             # mark-commands, block-commands (including slash trigger & active block helpers)
    │   │   ├── plugins.ts            # Input rules (#, >, [], ---, ```), keymap, selection/link inspectors
    │   │   ├── drag-drop.ts          # Block drag/drop reordering plugin
    │   │   ├── node-views/           # shared (DOM/icon/upload helpers), checklist-view, image-view
    │   │   ├── engine-browser.ts     # Scoped browser EditorEngineService (createEditorEngineBrowserLayer + editorEngineBrowserLayer)
    │   │   ├── test-engine.ts        # Test-only DOM-free editorEngineHeadlessLayer (excluded from coverage)
    │   │   └── test-helpers.ts       # Test-only DOM/editor fixtures (excluded from coverage)
    │   └── ui/                       # Pure effect/ui + effect/ui/html Features
    │       ├── drag-drop.ts          # Shared sidebar & directory drag-MIME decoding
    │       ├── primitives/           # button, icon-button, popover, floating-pill, icons
    │       ├── mount/                # editor-mount.ts, a11y-mount.ts, theme-mount.ts DOM bridges
    │       ├── views/                # List/Grid directory-view.ts
    │       ├── features/             # Stateful Html.component features
    │       │   ├── sidebar/          # sidebar.ts (Recursive tree, split folder click, nested DnD, ContextMenu, Theme)
    │       │   ├── header/           # Scroll-reactive bar, clickable full-path Breadcrumbs, collapsed Search fallback, transient save status
    │       │   ├── editor-overlays/  # Selection Bubble, Slash Picker, Block Gutter & Action Menu
    │       │   ├── search-palette/   # Workspace quick search palette (Cmd+K)
    │       │   └── undo-toast/       # Timed undo notification toast
    │       └── shell/                # app-model.ts, shortcuts.ts, app-shell.ts & app-shell-view.ts
    └── server/                       # Effect 4.2 Backend (HttpApi + Drizzle/bun:sqlite)
        ├── index.ts                  # Bun entrypoint (:memory: default or DATABASE_PATH)
        ├── services.ts               # ServerRepoService, MediaService & storage error helpers
        ├── db/
        │   ├── client.ts             # bun:sqlite + Drizzle client layer (WAL, busy_timeout, user_version migrations, initial seed)
        │   ├── schema.ts             # Drizzle sqliteTable schema (snake_case)
        │   └── migrations/           # 001_init.sql, 002_page_sort_order.sql, 003_file_kind.sql, 004_folder_indexes.sql
        ├── features/                 # Domain & streaming services
        │   ├── workspaces/           # events-service.ts (PubSub), events-routes.ts (SSE)
        │   └── media/                # media-service.ts (SQLite metadata + memory/disk blobs), routes.ts (binary upload/serve)
        ├── http/
        │   ├── api-handlers.ts       # Consolidated HttpApiBuilder group handlers + SSE mutation publishing
        │   ├── router.ts             # Combined HttpApi + raw media binary + SSE router
        │   └── test-app.ts           # Test-only createTypespaceAppLayer wiring helper (excluded from coverage)
        └── repos/                    # drizzle-server-repo.ts (unified SQLite page & folder repository)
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
