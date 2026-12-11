# Typespace — Full-Stack System Design & Database Architecture

> [!NOTE]
> **Unified Stack**: **Effect 4.2** (`effect@4.2.0`) end-to-end — **`effect/ui` + `effect/ui/kit`** on the frontend, **Vanilla ProseMirror** as an isolated Effect-managed editor island, **Effect `HttpApi`** on the server, **SQLite (`bun:sqlite` + `drizzle-orm/bun-sqlite`)** for persistence, and **local / R2-compatible media storage**. Zero React, zero TipTap.

---

## 1. End-to-End System Topology

```mermaid
flowchart TB
    subgraph Client["Web Client (Vite + effect/ui + Vanilla ProseMirror Island)"]
      SHELL["2-Zone effect/ui Shell<br/>(Sidebar · Header · Canvas · Popovers)"]
      PM["EditorEngine Service<br/>(Vanilla ProseMirror Island in Custom Element)"]
      BUF["Local Storage Sync / Buffer<br/>(localStorage + HttpApi Sync)"]
      SHELL <-->|"Stream<EditorEvent> / Command"| PM
      SHELL --> BUF
    end

    subgraph Server["Effect 4.2 Backend (Bun + effect/httpapi)"]
      API["Schema-First HttpApi Router<br/>(Auto-Typed Client + OpenAPI)"]
      PAGESVC["Page & Folder Repository<br/>(Optimistic Lock · Soft Delete)"]
      MEDIASVC["Media Upload Service<br/>(MIME & Size Validation · Binary Serving)"]
      API --> PAGESVC
      API --> MEDIASVC
    end

    subgraph Data["Persistence Tier"]
      PG[("SQLite (bun:sqlite + Drizzle)<br/>(JSON text + integer timestamps)")]
      OBJ[("Media Storage<br/>(Local disk / In-memory)")]
    end

    SHELL -->|"Typed HttpApiClient"| API
    SHELL -->|"PUT /api/media/upload/:id"| MEDIASVC
    PAGESVC --> PG
    MEDIASVC --> OBJ
```

---

## 2. Database Schema (SQLite via `bun:sqlite` + Drizzle)

### Design Decisions Baked Into the Schema
1. **Soft Deletes (`deleted_at`)**: Supports our minimalist **Undo Toast** (`POST /api/pages/:id/restore`) and safe folder deletion (moves pages to root).
2. **Optimistic Concurrency Control (`draft_version`)**: Every autosave sends `expectedVersion`. SQLite enforces `WHERE id = $1 AND draft_version = $2` so two open browser tabs never silently clobber each other.
3. **Canonical ProseMirror JSON + Plain-Text Projection**: Storing strict ProseMirror JSON (validated by `TypespaceDoc`) prevents XSS, decouples visual restyling from stored content, and keeps `plain_text` synced for search and Markdown copy.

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

## 3. Effect `HttpApi` Contract (Shared Schema, Zero Drift)

Because Effect 4.2 ships schema-first `HttpApi`, the backend route definitions automatically generate the frontend `HttpApiClient`—if an AI agent changes a field in a request or response `Schema`, both server and client fail TypeScript compilation immediately.

| Endpoint | Request / Behavior | Response / Typed Errors |
| :--- | :--- | :--- |
| `GET /api/workspaces/:wsId/tree` | Loads folders + lightweight page metadata (omits `draft_doc` JSON for fast initial paint) | `{ folders, pages }` |
| `GET /api/pages/:id` | Loads full page including `draft_doc` & `draft_version` | `PageRecord` \| `PageNotFoundError` |
| `POST /api/pages` | Creates new page in optional `folderId` | `PageRecord` |
| `PATCH /api/pages/:id` | Debounced autosave (`expectedVersion`, optional `folderId`, `title`, `draftDoc`) | `{ id, draftVersion, updatedAt }` \| `VersionConflictError (409)` |
| `DELETE /api/pages/:id` | Sets `deleted_at = NOW()` (soft delete) | `{ deletedAt }` |
| `POST /api/pages/:id/restore` | Clears `deleted_at` (powers Undo Toast) | `PageMeta` |
| `POST /api/folders` / `PATCH` / `DELETE` | Create, rename, toggle open, reorder, or delete folder (deleting a folder atomically sets `pages.folder_id = NULL` inside a SQL transaction) | `FolderRecord` \| `FolderNotFoundError` |
| `POST /api/media/presign` | Validates MIME (`image/jpeg, png, webp, avif, gif`) & `byteSize <= 10MB`, inserts asset, returns upload/public URL | `{ assetId, uploadUrl, publicUrl }` \| `InvalidMediaError` |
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

### B. Direct Image Upload
1. User inserts `/image` or drops/picks a file in the image node view Pill.
2. Client shows instant preview while running image upload through `ClientMediaService`.
3. Server validates MIME/size, accepts binary `PUT /api/media/upload/:id`, confirms the asset, and ProseMirror updates the `image_block` node attribute cleanly.

---

## 5. Swappable Effect `Layer` Strategy (Local-First Now → SQLite Later)

Because UI `Command`s depend only on Effect `Context.Service` interfaces (`WorkspaceSyncService`, `ClientMediaService`, `EditorEngineService`), the app works locally on Day 1 and swaps in HTTP + SQLite persistence by composing `Layer`s in `main.ts`:

```text
Day 1 (Local-First / Zero Infra):
  AppLayer = LocalWorkspaceSync + LocalMediaClient + EditorEngineBrowserLayer

Day 2 (Full-Stack SQLite Server):
  AppLayer = HttpWorkspaceSync  + HttpMediaClient  + EditorEngineBrowserLayer

CI / Automated Tests (Browser-Free):
  TestLayer = InMemoryWorkspaceStorage + MockMediaClient + EditorEngineHeadlessLayer
```

---

## 6. Workspace Layout

```text
typespace/
├── DESIGN.md                         # Canonical Typespace Design System
├── package.json                      # Pinned effect@4.2.0 + prosemirror-* + vite + tailwind
├── tsconfig.json                     # strict: true, exactOptionalPropertyTypes: true
├── native/                           # Native Rust desktop app (GPUI + prosemirror-rs)
│   ├── Cargo.toml                    # GPUI, gpui_platform, prosemirror-rs
│   ├── rust-toolchain.toml           # Pinned Rust 1.100.0 toolchain
│   └── src/
│       ├── main.rs                   # GPUI window bootstrap & keyboard bindings
│       ├── schema.rs                 # Wire-compatible Typespace ProseMirror schema
│       ├── workspace.rs              # Pure WorkspaceData, onboarding seeds & atomic JSON persistence
│       ├── theme.rs / icons.rs       # Warm Alabaster / Soft Obsidian tokens & Lucide SVG atlas
│       ├── text_input.rs             # Reusable single-line IME/selection input
│       ├── editor/                   # ProseEditor, commands, overlays, image_view, media
│       └── shell/                    # App shell, sidebar, header, Cmd+K search palette
└── src/
    ├── shared/                       # 100% Pure Effect + Schema, tokens & icon paths (zero DOM/SQL)
    │   ├── domain/
    │   │   ├── document.ts           # TypespaceDoc, Block schemas, seed notes/folders
    │   │   ├── workspace.ts          # WorkspaceSyncService & domain errors
    │   │   └── export.ts             # Pure TypespaceDoc -> Markdown exporter
    │   ├── api/
    │   │   ├── contracts.ts          # Shared DTOs (WorkspaceTree, PageRecord, SavePageInput, ...)
    │   │   └── typespace-api.ts      # Shared client-safe HttpApi contract
    │   ├── icons/icon-paths.ts       # Pure SVG path definitions shared by UI & NodeViews
    │   └── styles/tokens.css         # Typespace Light/Dark CSS tokens
    ├── client/
    │   ├── main.ts                   # Frontend entry point mounting AppShell
    │   ├── styles/app.css            # Memo canvas and ProseMirror block styles
    │   ├── services/                 # Swappable Frontend Effect Services & Layers
    │   │   ├── api-client.ts         # Typed HttpApiClient connecting to src/server
    │   │   ├── local-storage-workspace.ts # Day 1 zero-infra localStorage persistence
    │   │   ├── workspace-sync.ts     # HttpApi sync layer + localStorage buffer + conflict handling
    │   │   └── media-client.ts       # ClientMediaService (presign + binary upload)
    │   ├── editor/                   # Isolated Vanilla ProseMirror Island (zero ui/ imports)
    │   │   ├── schema.ts             # ProseMirror Schema synced 1:1 with shared/domain/document.ts
    │   │   ├── contract.ts           # EditorEngineService tag, EditorAction & EditorEvent unions
    │   │   ├── commands/             # mark-commands, media-commands, block-commands
    │   │   ├── plugins.ts            # Input rules (#, >, [], ---, ```), slash trigger, keymap
    │   │   ├── drag-drop.ts          # Block drag/drop reordering plugin
    │   │   ├── node-views/           # dom-icons, shared, checklist-view, image-view
    │   │   ├── engine-browser.ts     # Scoped browserLayer EditorView engine
    │   │   └── engine-headless.ts    # Deterministic headless testLayer engine
    │   └── ui/                       # Pure effect/ui + effect/ui/html Components
    │       ├── icons.ts              # Declarative 14px SVG stroke icon registry
    │       ├── mount/                # editor-mount.ts, a11y-mount.ts, theme-mount.ts DOM bridges
    │       ├── features/             # Stateful Html.component features
    │       │   ├── sidebar/          # sidebar.ts, sidebar-view.ts (Folders, Drag-to-Reorder, ContextMenu, Theme)
    │       │   ├── header/           # Scroll-reactive bar, Breadcrumb, collapsed Search fallback, transient save status
    │       │   ├── editor-overlays/  # Selection Bubble, Slash Picker, Block Gutter & Action Menu
    │       │   ├── search-palette/   # Workspace quick search palette (Cmd+K)
    │       │   └── undo-toast/       # Timed undo notification toast
    │       └── shell/                # app-model.ts, shortcuts.ts, app-shell.ts & app-shell-view.ts
    └── server/                       # Effect 4.2 Backend (HttpApi + Drizzle/bun:sqlite)
        ├── index.ts                  # Bun entrypoint
        ├── services.ts               # ServerRepoService & MediaService interfaces
        ├── db/
        │   ├── client.ts             # bun:sqlite + Drizzle client layer (WAL, busy_timeout, user_version migrations)
        │   ├── schema.ts             # Drizzle sqliteTable schema (snake_case)
        │   └── migrations/           # 001_init.sql, 002_page_sort_order.sql
        ├── features/                 # Vertical feature slices
        │   ├── workspaces/handler.ts
        │   ├── pages/handler.ts
        │   ├── folders/handler.ts
        │   └── media/                # handler.ts, media-service.ts
        ├── http/router.ts            # Combined HttpApi + raw media binary router
        └── repos/                    # repo-helpers.ts, drizzle-{pages,folders,server-repo}.ts, in-memory-server-repo.ts, server-repo.contract.ts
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
