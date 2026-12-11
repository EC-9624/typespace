# Typespace — Agent & Engineering Guide

Typespace is a minimalist, modular WYSIWYG personal memo and productivity workspace built with **Effect 4.2** (`effect/ui` + `effect/ui/kit`), **Vanilla ProseMirror** (isolated editor island), **Tailwind CSS**, and **Bun**. Zero React, zero TipTap.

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
- `bun run test` — `@effect/vitest` deterministic test suite

## Architectural Invariants

- Keep `src/shared/` 100% pure `effect` + `Schema` (zero DOM, zero ProseMirror, zero SQL imports).
- Keep ProseMirror strictly isolated inside `src/client/editor/` (zero imports from `src/client/ui/`); communicate with `src/client/ui/` only via typed `EditorAction` commands and `Stream<EditorEvent>` subscriptions.
- Never add static Word/Google Docs top formatting toolbars or decorative counters (`xxx words`, `xx blocks`).
- Use `tools/oxlint/anti-slop` as vendored project rules; do not disable rules without an explicit `SAFETY:` justification where required.

## Testing Conventions

Follow the 4-tier test layout and rules in `STYLE_GUIDE.md` ("Testing") and `.agents/skills/effect/references/TESTING.md`:

- **1:1 co-location & layer boundaries**: `foo.test.ts` tests `foo.ts` only. Never import `src/client/editor/` or `src/client/ui/` inside `src/shared/**/*.test.ts`, and never put unrelated domain/UI tests inside `src/client/services/*.test.ts`.
- **Minimal exports & per-export `describe` coverage**: Keep internal helpers and component props schemas unexported; in every behavioral `*.test.ts`, include a `describe("<exportedSymbol>", ...)` block for each exported runtime function, layer, mount, or component.
- **One behavior per test**: Group by exported symbol with `describe(...)`; split any `it` / `it.effect` that tests multiple unrelated behaviors or grows past ~35 lines.
- **Right harness for each tier**:
  - Pure synchronous logic (`src/shared/`, `src/client/editor/commands/`, `src/client/editor/plugins.ts`) → plain `it(...)` (no unnecessary `Effect.sync` wrapper).
  - Effect services, streams, and timers → `it.effect(...)` with explicit `Layer`s, `TestClock`, and `Deferred` / `Queue` (no `Effect.yieldNow` races or real sleeps).
  - Shared repository implementations (`InMemory` + `Drizzle`) → reusable `*.contract.ts` suite run against every implementation.
  - UI state machines (`AppShell`) → `Story.make(...)` (plus focused `HtmlPlay` flows for wired multi-layer behavior); individual UI components → `HtmlScene` / `HtmlPlay`.
  - HTTP transport (`src/server/http/router.test.ts`) → `HttpApiTest` and `HttpRouter.toWebHandler` focused on transport, status codes, media routes, and OpenAPI.
- **No conditional assertions**: Never guard `expect(...)` inside `if (Option.isSome(...))` or `if (err instanceof ...)`; unwrap or fail loudly with `Option.getOrThrow` / `expect.unreachable()`.
