# Typespace — Agent & Engineering Guide

Typespace (`0.1.0-beta.1`, active beta) is a minimalist, modular WYSIWYG personal memo and productivity workspace organized as a multi-client monorepo: **Web** (`apps/web/`, Effect 4.2 `effect/ui` + Vanilla ProseMirror + Tailwind CSS), **Web UI Library** (`packages/ui/`, `@typespace/ui`), **Server** (`apps/server/`, Bun + Effect `HttpApi` + Drizzle/SQLite), **Native UI Library** (`crates/typespace-ui/`, reusable GPUI `RenderOnce` crate), **Native Desktop** (`apps/native/`, Rust + GPUI + `prosemirror-rs`), **Shared Core** (`packages/shared/`), and cross-client schemas & behavioral parity fixtures (`contracts/`). Zero React, zero TipTap.

## Required Reading Before Editing

1. **`STYLE_GUIDE.md`** — Mandatory code style rules (no `else`, no destructuring, no aliased/star imports, `const` over `let`, Bun APIs, bound services in `Effect.gen`, Drizzle `snake_case`).
2. **`.agents/skills/effect/SKILL.md`** — Effect v4 patterns and branch references (`SCHEMA.md`, `SERVICES_LAYERS.md`, `STREAMS.md`, `TESTING.md`, etc.).
3. **`DESIGN.md`** — Typespace design language, explicit anti-goals, Light/Dark CSS tokens, 2-zone sticky layout, and menu specifications.
4. **`ARCHITECTURE.md`** — Full-stack system topology, ProseMirror ↔ `effect/ui` boundary, SQLite (`bun:sqlite` + Drizzle) schema, and swappable Effect `Layer` strategy.

## Verification Gate

Run the full check suite after every change:

```bash
bun run check
```

This runs:
- `bun run contracts:check` — verifies `contracts/{openapi,prosemirror-schema,design-tokens,block-registry}.json`, `packages/ui/src/styles/tokens.css`, and `crates/typespace-ui/src/{theme_tokens,icons_generated}.rs` match `packages/shared/`
- `bun run lint` — Oxlint with vendored `anti-slop`, `anti-slop-effect`, and style-guide rules
- `bun run typecheck` — `tsc --noEmit` (`strict: true`, `exactOptionalPropertyTypes: true`)
- `bun run diagnostics` — `@effect/tsgo` Effect Language Service diagnostics (`0 errors, 0 warnings, 0 messages`)
- `bun run test` — `@effect/vitest` deterministic test suite (including `packages/shared/src/domain/parity.test.ts` against `contracts/parity-fixtures.json`)

For Rust / GPUI changes, also run from the repo root (pinned via root `rust-toolchain.toml`):

```bash
cargo test --workspace --locked --offline
RUSTFLAGS="-D warnings" cargo check --workspace --all-targets --locked --offline
# Run the desktop app: cargo run -p typespace-gpui
```

Whenever you change `packages/shared/src/api/typespace-api.ts`, `packages/shared/src/domain/prosemirror-spec.ts`, `packages/shared/src/domain/block-registry.ts`, `packages/shared/src/design/tokens.ts`, or `packages/shared/src/icons/icon-paths.ts`, regenerate the contract files with `bun run contracts:generate`.

## Architectural Invariants

- Keep `packages/shared/` 100% pure `effect` + `Schema` (zero DOM, zero ProseMirror, zero SQL imports).
- Keep `packages/ui/` (`@typespace/ui`) and `crates/typespace-ui/` (`typespace-ui`) standalone with zero imports from `apps/*`, and keep GPUI primitives encapsulated behind `#[derive(IntoElement)]` / `RenderOnce` components.
- Keep `contracts/parity-fixtures.json` passing in both TS (`packages/shared/src/domain/parity.test.ts`) and Rust (`apps/native/src/schema.rs`), including Markdown export, plain-text extraction, seed workspace, and nested `filesystemTree` invariants, and keep `contracts/block-registry.json` aligned with both clients.
- Route workspace screens through `WorkspaceView` / `FILE_RENDERER_REGISTRY` (Web) and `WorkspaceView` / `FileKind` (Native) so new file types (`canvas`, `database`) and workspace views plug in without modifying sidebar, directory view, or sync plumbing.
- Keep ProseMirror strictly isolated inside `apps/web/src/editor/` (zero imports from `apps/web/src/ui/`); communicate with `apps/web/src/ui/` only via typed `EditorAction` commands and `Stream<EditorEvent>` subscriptions.
- Never add static Word/Google Docs top formatting toolbars or decorative counters (`xxx words`, `xx blocks`).
- Use `tools/oxlint/anti-slop` as vendored project rules; do not disable rules without an explicit `SAFETY:` justification where required.

## Testing Conventions

Follow the 4-tier test layout and rules in `STYLE_GUIDE.md` ("Testing") and `.agents/skills/effect/references/TESTING.md`:

- **1:1 co-location & layer boundaries**: `foo.test.ts` tests `foo.ts` only. Never import `apps/web/src/editor/` or `apps/web/src/ui/` inside `packages/shared/src/**/*.test.ts`, and never put unrelated domain/UI tests inside `apps/web/src/services/*.test.ts`.
- **Minimal exports & per-export `describe` coverage**: Keep internal helpers and component props schemas unexported; in every behavioral `*.test.ts`, include a `describe("<exportedSymbol>", ...)` block for each exported runtime function, layer, mount, or component.
- **One behavior per test**: Group by exported symbol with `describe(...)`; split any `it` / `it.effect` that tests multiple unrelated behaviors or grows past ~35 lines.
- **Right harness for each tier**:
  - Pure synchronous logic (`packages/shared/src/`, `apps/web/src/editor/commands/`, `apps/web/src/editor/plugins.ts`) → plain `it(...)` (no unnecessary `Effect.sync` wrapper).
  - Effect services, streams, and timers → `it.effect(...)` with explicit `Layer`s, `TestClock`, and `Deferred` / `Queue` (no `Effect.yieldNow` races or real sleeps).
  - Shared repository implementations (`InMemory` + `Drizzle`) → reusable `*.contract.ts` suite run against every implementation.
  - UI state machines (`AppShell`) → `Story.make(...)` (plus focused `HtmlPlay` flows for wired multi-layer behavior); individual UI components → `HtmlScene` / `HtmlPlay`.
  - HTTP transport (`apps/server/src/http/router.test.ts`) → `HttpApiTest` and `HttpRouter.toWebHandler` focused on transport, status codes, media routes, and OpenAPI.
- **No conditional assertions**: Never guard `expect(...)` inside `if (Option.isSome(...))` or `if (err instanceof ...)`; unwrap or fail loudly with `Option.getOrThrow` / `expect.unreachable()`.
