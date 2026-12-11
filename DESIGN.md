# Typespace — Design Language & Design System Reference

> [!NOTE]
> **Purpose**: Single source of truth for the **Typespace** minimalist modular WYSIWYG editor. Captures every design decision, semantic token, layout invariant, and component pattern established through our visual explorations and interactive prototyping—ready for design handoff, production engineering, or future AI-assisted iterations.

---

## 1. Product Aim & Explicit Anti-Goals

### What We Are Aiming For
A **clean, calm, modern minimalist personal memo and productivity workspace**—built for quick capture, checklists, technical notes, embedded images, and structured knowledge while keeping the interface whisper-quiet until the exact moment of intent.

### Explicit Anti-Goals (Guardrails Learned During Exploration)
| What We Reject | What We Do Instead |
| :--- | :--- |
| **Office formatting ribbons** (Word / Google Docs static top rows) | **Zero top formatting toolbar.** Inline styling lives strictly in a contextual floating selection bubble; blocks live behind `/` and hover-revealed `+` / `⋮⋮` gutter controls. |
| **Blog CMS / publishing bloat** (`Publish`, `/p/:slug`, draft badges, subtitles, per-page fonts, outline rails) | **Always-editable 2-zone memo workspace**: Left directory sidebar + centered writing canvas (`680px` measure in default Sans typography). |
| **Visual gimmicks** (heavy ambient gradients, crosshairs, decorative art-book clutter) | **Restrained architectural minimalism**: calm neutral surfaces, `1px` hairlines, crisp typography, generous whitespace. |
| **Decorative telemetry** (random `196 words`, `12 blocks`, `2 min read`) | **Earn every word on screen.** Show only directly useful workspace feedback (breadcrumb path, live `Saving…` / `Saved` state). |
| **Demo-toy settings** (accent color dots, redundant export modals, unrequested layout switches) | **Strict Workspace vs. Note separation**: Workspace search (`⌘K`), folders, page actions, and theme (`Light / Dark`) live in the sidebar; the header stays whisper-quiet with breadcrumb and transient save feedback. |
| **Jarring confirmation dialogs** (`window.confirm` / `window.prompt`) | **Inline editing + Undo Toast**: inline link input inside the selection bubble, inline sidebar renaming, and instant deletes backed by a 5.5s bottom **Undo** pill. |

---

## 2. Five Core Design Principles

1. **Canvas First, Chrome Second** — Static UI recedes into muted tones; controls appear smoothly on hover, selection, or `/` trigger.
2. **Modular Over Linear** — Every block (prose, heading, checklist, callout, pull quote, code block, divider, resizable image) is a first-class draggable, reorderable, transformable unit.
3. **Workspace vs. Note Clarity** — Left sidebar owns *workspace* navigation, quick search (`⌘K`), folders, page actions (`···`), and global theme. Top bar stays whisper-quiet (sidebar toggle, collapsed-sidebar search fallback, breadcrumb, and transient save status).
4. **Uniform Micro-Craft** — All menus share one visual language: uniform `14px` stroke SVG icons (`stroke-width: 1.75–1.9`), tight row rhythm, and unified dark floating pills for transient overlays.
5. **Keyboard & Mouse Parity** — Every structural action works visually (drag `⋮⋮`, click `+`, drag image edges, drag sidebar items) *and* seamlessly from the keyboard (`# `, `> `, `[] `, `---`, ```` ``` ````, `/`, `⌘K`, `⌘\`, `⌘S`).

---

## 3. Semantic Design Tokens

Copy-paste ready CSS custom properties for Light (*Warm Alabaster*) and Dark (*Soft Obsidian*) modes:

```css
/* Light Theme — Warm Alabaster */
[data-theme="light"] {
  --ed-canvas: #FAF9F6;          /* Primary writing surface */
  --ed-sidebar: #F5F3EE;         /* Left directory rail */
  --ed-elevated: #FFFFFF;        /* Popovers, cards, selected sidebar item */
  --ed-subtle: #F1EFEA;          /* Callouts, segmented track, secondary surface */
  --ed-subtle-hover: #E9E6DF;    /* Ghost button & row hover */
  --ed-border: #E8E5DE;          /* 1px hairline dividers & card borders */
  --ed-border-strong: #D5D1C7;   /* Drag borders, checkboxes, inactive dots */

  --ed-ink: #1A1917;             /* Primary headings & body prose */
  --ed-ink-2: #625F58;           /* Subtitles, secondary icons, descriptions */
  --ed-ink-muted: #9D9990;       /* Placeholders, metadata, inactive TOC items */

  --ed-accent: #C85A32;          /* Caret, drop guide line, active slider, CTA */
  --ed-accent-soft: rgba(200, 90, 50, 0.11);
  --ed-highlight: #F3E6C8;       /* Warm sand text highlight */
  --ed-code-bg: #EFECE6;         /* Inline code pill */
  --ed-code-block-bg: #F4F2EC;   /* Code snippet surface */

  /* Transient dark overlay system (Selection Bubble, Media Pills, Undo Toast) */
  --ed-bubble-bg: #1A1917;
  --ed-bubble-ink: #FAF9F6;
  --ed-bubble-hover: rgba(255, 255, 255, 0.12);
  --ed-bubble-border: rgba(255, 255, 255, 0.09);

  --ed-shadow-pop: 0 12px 32px -8px rgba(24, 22, 18, 0.13), 0 2px 8px -2px rgba(24, 22, 18, 0.06);
  --ed-shadow-drag: 0 14px 34px -8px rgba(24, 22, 18, 0.14), 0 0 0 1px var(--ed-border-strong);
}

/* Dark Theme — Soft Obsidian */
[data-theme="dark"] {
  --ed-canvas: #111215;
  --ed-sidebar: #141519;
  --ed-elevated: #1A1C22;
  --ed-subtle: #171920;
  --ed-subtle-hover: #21242E;
  --ed-border: #22252E;
  --ed-border-strong: #323745;

  --ed-ink: #EDEDEF;
  --ed-ink-2: #989CA8;
  --ed-ink-muted: #5C606E;

  --ed-accent: #E07A5F;
  --ed-accent-soft: rgba(224, 122, 95, 0.16);
  --ed-highlight: rgba(217, 155, 76, 0.24);
  --ed-code-bg: #20232D;
  --ed-code-block-bg: #15171E;

  --ed-bubble-bg: #20232C;
  --ed-bubble-ink: #F3F4F6;
  --ed-bubble-hover: rgba(255, 255, 255, 0.11);
  --ed-bubble-border: rgba(255, 255, 255, 0.1);

  --ed-shadow-pop: 0 18px 42px -8px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.07);
  --ed-shadow-drag: 0 18px 42px -8px rgba(0, 0, 0, 0.62), 0 0 0 1px var(--ed-border-strong);
}
```

### Radius, Elevation & Motion Tokens
- **Radii**: `6px` (`rounded-md`) for icon buttons & pills inside menus · `10px–12px` (`rounded-xl`) for popovers, cards, media frames · `999px` for status indicators and Undo toast.
- **Elevation**: Static chrome uses **`1px solid var(--ed-border)` with zero drop shadow**. Shadows are reserved strictly for transient floating layers (popovers, dragged blocks, bubbles).
- **Motion Curves**:
  - Hover & active states: `110ms–140ms ease`
  - Popovers (`popIn`): `130ms cubic-bezier(0.16, 1, 0.3, 1)` (`opacity 0→1`, `translateY 4px→0`, `scale 0.985→1`)
  - Layout shifts (sidebar collapse): `220ms cubic-bezier(0.16, 1, 0.3, 1)`

---

## 4. Typography & Canvas Measure

| Role | Size | Line Height | Weight / Tracking | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Page Title** | `38px` (`32px` mobile) | `1.15` | `700` / `-0.03em` | Single crisp default UI/prose Sans scale |
| **Heading 1** | `26px` (`24px` mobile) | `1.28` | `600` / `-0.022em` | `# ` input rule |
| **Heading 2** | `20px` (`19px` mobile) | `1.35` | `600` / `-0.015em` | `## ` input rule |
| **Body Prose** | `16px` | `1.74` | `400` | Optimal `~66–72ch` line measure (`max-w-[720px]` reading shell) |
| **Pull Quote** | `18.5px` italic | `1.60` | `400` | `2px` left accent rule (`--ed-accent`) |
| **Code Snippet** | `13px` mono | `1.65` | `400` | `JetBrains Mono` / system monospace |
| **UI Chrome & Menus** | `12px` (`10px` group labels) | `1.35` | `500` UI / `600` caps | Crisp system Sans |

---

## 5. 2-Zone Sticky Layout Architecture

```mermaid
flowchart LR
    subgraph Shell["Viewport-Locked App Shell (100vh, overflow: hidden)"]
      direction LR
      SB["Zone 1: Sticky Left Sidebar (240px)<br/>Brand · +Folder / +Page · Search (Cmd+K)<br/>Collapsible Folders · Flat Drag-to-Reorder<br/>Footer: Light / Dark Toggle"]
      subgraph WS["Scrollable Workspace (#workspace-scroll, overflow-y: auto)"]
        direction TB
        HDR["Sticky Header (48px, borderless until scroll > 10px)<br/>Left: Sidebar Toggle · (Search when collapsed) · Folder / Title<br/>Right: Transient Save Status (hidden when idle)"]
        CANVAS["Zone 2: Centered Memo Canvas (max 720px)<br/>Page Title Input<br/>Draggable Blocks (+ / ⋮⋮ gutter) · Images · Checklists<br/>42vh Bottom Scroll Breathing Room"]
      end
    end
```

### Responsive Behavior
- **Desktop (`≥ 768px`)**: Persistent collapsible `240px` left sidebar and centered writing canvas (`max-w-[720px]`).
- **Mobile (`< 768px`)**: Left sidebar converts into a slide-over drawer with translucent backdrop (`⌘\` also toggles anytime).

---

## 6. Component & Menu System Inventory

| Component / Menu | Trigger | Contents & Behavior |
| :--- | :--- | :--- |
| **Floating Selection Bubble** | Highlight any prose | Dark floating pill: `B · I · U · S \| </> · Highlight · Link`. Inline URL input (`Enter` apply, `Esc` cancel). Preserves selection on `mousedown`. |
| **Slash Block Picker & Gutter `+`** | Type `/` on a line or click gutter `+` | `/` opens grouped (`Text`, `Modular`) block menu with `/query` badge, uniform `14px` stroke SVG icons, and `↑`/`↓`/`Enter`/`Esc` navigation. Clicking gutter `+` inserts an empty paragraph below. |
| **Block Handle Menu** | Click left-gutter `⋮⋮` (drag to reorder) | Vertical `Turn into` list (`Paragraph`, `Heading 1`, `Heading 2`, `Checklist`, `Callout`, `Quote`, `Code Block` with icons & active checkmark) + `Move up`, `Move down`, `Duplicate`, `Delete`. |
| **Image NodeView & Upload** | Insert `/image` or click image action pill | Local data-URL or server presigned upload, inline caption edit, symmetric width resize, remove action. |
| **Quick Search Palette (`⌘K`)** | Sidebar search bar, collapsed header icon, or `⌘K` | Live filter over titles, folders, and extracted body snippets with keyboard navigation (`↑`/`↓`/`Enter`/`Esc`). |
| **Sidebar Directory & Context Menus** | Hover folder/page `···` or drag rows | Collapsible folders + root notes rendered cleanly in one hierarchy, inline rename (`Enter`/`Esc`), `Copy Markdown` (with inline `Copied` feedback), `Duplicate`, drag-to-reorder pages and folders, safe folder/page delete backed by bottom **Undo Toast**. |

---

## 7. Keyboard & Persistence Architecture

- **Markdown Input Rules**: `# ` (H1), `## ` (H2), `> ` (Pull Quote), `[] ` (Checklist), `---` (Divider), ```` ``` ```` (Code Block).
- **Navigation & Shortcuts**: `⌘K` / `Ctrl+K` (Search palette), `⌘\` (Toggle sidebar), `⌘S` (Save now), `⌘B`/`⌘I`/`⌘U` (Inline formatting), `Escape` (Close active overlay).
- **Local Persistence**: Automatic `localStorage` persistence saving `folders`, `pages`, `activePageId`, and workspace `theme` on every change, optionally paired with HTTP + SQLite sync.
