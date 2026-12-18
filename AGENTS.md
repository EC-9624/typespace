# Typespace — Agent & Engineering Guide

Typespace (`0.1.0-beta.1`, active beta) is a minimalist, modular WYSIWYG personal memo and productivity workspace built as a single Bun full-stack TypeScript package: **Shared Domain & API** (`src/shared/`, pure Effect 4.2 + `Schema`), **Web Client** (`src/web/`, Effect 4.2 `effect/ui` + Vanilla ProseMirror + Tailwind CSS), and **Server** (`src/server/`, Bun + Effect `HttpApi` + Drizzle/`bun:sqlite`). Zero React, zero TipTap. (The paused Rust/GPUI desktop prototype is preserved on the local `archive/native-gpui` git branch.)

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
- `bun run lint` — Oxlint with vendored `anti-slop`, `anti-slop-effect`, and style-guide rules
- `bun run typecheck` — `tsc --noEmit` (`strict: true`, `exactOptionalPropertyTypes: true`)
- `bun run diagnostics` — `@effect/tsgo` Effect Language Service diagnostics (`0 errors, 0 warnings, 0 messages`)
- `bun run test` — `@effect/vitest` deterministic test suite (running against Drizzle + `bun:sqlite` `:memory:` for server/sync tests)

## Architectural Invariants

- Keep `src/shared/` 100% pure `effect` + `Schema` (zero DOM, zero ProseMirror, zero SQL imports).
- Keep reusable web UI primitives in `src/web/ui/primitives/` and Light/Dark CSS tokens in `src/web/styles/tokens.css`.
- Route workspace screens through `WorkspaceView` and `FileKind` (`src/shared/domain/document.ts`) in `src/web/ui/shell/app-shell-view.ts` so new file types (`canvas`, `database`) and workspace views plug in without modifying sidebar, directory view, or sync plumbing.
- Keep ProseMirror strictly isolated inside `src/web/editor/` (zero imports from `src/web/ui/`); communicate with `src/web/ui/` only via typed `EditorAction` commands and `Stream<EditorEvent>` subscriptions.
- Use `DrizzleServerRepoLayer` + `sqliteDbLayer(...)` (`:memory:` by default, or `DATABASE_PATH` on disk) as the single server persistence implementation so dev, tests, and production exercise the exact same SQLite queries and migrations.
- Never add static Word/Google Docs top formatting toolbars or decorative counters (`xxx words`, `xx blocks`).
- Use `tools/oxlint/anti-slop` as vendored project rules; do not disable rules without an explicit `SAFETY:` justification where required.

## Testing Conventions

Follow the 4-tier test layout and rules in `STYLE_GUIDE.md` ("Testing") and `.agents/skills/effect/references/TESTING.md`:

- **1:1 co-location & layer boundaries**: `foo.test.ts` tests `foo.ts` only. Never import `src/web/editor/` or `src/web/ui/` inside `src/shared/**/*.test.ts`, and never put unrelated domain/UI tests inside `src/web/services/*.test.ts`.
- **Reserved `test-*.ts` naming**: Reserve `test-*.ts` (and `test-*/**`) strictly for test-only doubles, fixtures, and harnesses — excluded from V8 coverage in `vitest.config.ts` and banned from production imports by `oxlint.config.ts`. Never name a production module `test-*.ts`.
- **Minimal exports & per-export `describe` coverage**: Keep internal helpers and component props schemas unexported; in every behavioral `*.test.ts`, include a `describe("<exportedSymbol>", ...)` block for each exported runtime function, layer, mount, or component.
- **One behavior per test**: Group by exported symbol with `describe(...)`; split any `it` / `it.effect` that tests multiple unrelated behaviors or grows past ~35 lines.
- **Right harness for each tier**:
  - Pure synchronous logic (`src/shared/`, `src/web/editor/commands/`, `src/web/editor/plugins.ts`) → plain `it(...)` (no unnecessary `Effect.sync` wrapper).
  - Effect services, streams, and timers → `it.effect(...)` with explicit `Layer`s, `TestClock`, and `Deferred` / `Queue` (no `Effect.yieldNow` races or real sleeps).
  - Server repository (`src/server/repos/drizzle-server-repo.test.ts`) → runs directly against real `bun:sqlite` `:memory:` via `sqliteDbLayer(":memory:")`.
  - UI state machines (`AppShell`) → `Story.make(...)` (plus focused `HtmlPlay` flows for wired multi-layer behavior); individual UI components → `HtmlScene` / `HtmlPlay`.
  - HTTP transport (`src/server/http/router.test.ts`) → `HttpApiTest` and `HttpRouter.toWebHandler` focused on transport, status codes, media routes, SSE, and OpenAPI.
- **No conditional assertions**: Never guard `expect(...)` inside `if (Option.isSome(...))` or `if (err instanceof ...)`; unwrap or fail loudly with `Option.getOrThrow` / `expect.unreachable()`.
