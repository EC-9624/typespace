import { describe, expect, it } from "@effect/vitest"
import { EditorState, type Transaction } from "prosemirror-state"
import { type EditorView } from "prosemirror-view"
import { type BlockNode } from "../../shared/domain/document.ts"
import {
  appendParagraphOnArrowDown,
  applyHorizontalRuleTrigger,
  createEditorPlugins,
  exitBlockBelow,
  exitCodeBlockOnTrailingEnter,
  findLinkRunAtCursor,
  handleContainerEnter,
  indentCodeBlock,
  insertHardBreak,
  inspectActiveLink,
  inspectSelectionMarks,
  outdentCodeBlock,
  rangeAllowsMark,
  resetBlockOnBackspace,
  splitChecklistOnEnter,
} from "./plugins.ts"
import { proseMirrorSchema } from "./schema.ts"
import { makeState, requireState, requireValue, runCommand, selectText } from "./test-helpers.ts"

function dispatchKeyDown(
  state: EditorState,
  init: { readonly key: string; readonly shiftKey?: boolean; readonly modKey?: boolean },
): EditorState | null {
  const isMac = typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform)
  const mod = init.modKey ?? false
  const results: Array<EditorState> = []

  const stubView: EditorView = Object.assign(Object.create(null), {
    state,
    dispatch: (tr: Transaction) => {
      results.push(state.apply(tr))
    },
  })

  const fakeEvent: KeyboardEvent = Object.assign(Object.create(null), {
    key: init.key,
    keyCode: init.key.toUpperCase().charCodeAt(0),
    shiftKey: init.shiftKey ?? false,
    altKey: false,
    ctrlKey: mod && !isMac,
    metaKey: mod && isMac,
  })

  state.plugins.some((plugin) => Boolean(plugin.props.handleKeyDown?.call(plugin, stubView, fakeEvent)))

  return results[0] ?? null
}

function dispatchTextInput(state: EditorState, text: string): EditorState | null {
  const results: Array<EditorState> = []
  const from = state.selection.from
  const to = state.selection.to

  const stubView: EditorView = Object.assign(Object.create(null), {
    state,
    dispatch: (tr: Transaction) => {
      results.push(state.apply(tr))
    },
  })

  state.plugins.some((plugin) =>
    Boolean(
      plugin.props.handleTextInput?.call(plugin, stubView, from, to, text, () =>
        state.tr.insertText(text, from, to),
      ),
    ),
  )

  return results[0] ?? null
}

describe("applyHorizontalRuleTrigger", () => {
  it("replaces a standalone --- paragraph with a horizontal_rule and trailing paragraph", () => {
    const state = makeState([{ type: "paragraph", content: [{ type: "text", text: "---" }] }])

    const tr = requireValue(
      applyHorizontalRuleTrigger(state, 1, 4),
      "Expected horizontal rule trigger transaction",
    )

    const next = state.apply(tr)

    expect(Array.from({ length: next.doc.childCount }, (_, idx) => next.doc.child(idx).type.name)).toEqual([
      "horizontal_rule",
      "paragraph",
    ])
  })

  it("ignores --- inside non-paragraph blocks", () => {
    const state = makeState([{ type: "blockquote", content: [{ type: "text", text: "---" }] }])

    expect(applyHorizontalRuleTrigger(state, 1, 4)).toBeNull()
  })
})

describe("resetBlockOnBackspace", () => {
  const resettableBlocks: ReadonlyArray<{ readonly label: string; readonly block: BlockNode }> = [
    {
      label: "heading",
      block: { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    },
    {
      label: "blockquote",
      block: { type: "blockquote", content: [{ type: "text", text: "Quote" }] },
    },
    {
      label: "callout",
      block: { type: "callout", content: [{ type: "text", text: "Note" }] },
    },
    {
      label: "checklist_item",
      block: { type: "checklist_item", attrs: { checked: false }, content: [{ type: "text", text: "Task" }] },
    },
  ]

  it.each(resettableBlocks)("resets $label to paragraph at offset 0", (entry) => {
    const state = selectText(makeState([entry.block]), 1)

    const next = requireValue(
      runCommand(state, resetBlockOnBackspace),
      `Expected Backspace at offset 0 to reset ${entry.label}`,
    )

    expect({
      type: next.doc.child(0).type.name,
      text: next.doc.child(0).textContent,
    }).toEqual({
      type: "paragraph",
      text: state.doc.child(0).textContent,
    })
  })

  it("does not intercept Backspace when the cursor is past offset 0", () => {
    const state = selectText(
      makeState([{ type: "callout", content: [{ type: "text", text: "Note" }] }]),
      3,
    )

    expect(runCommand(state, resetBlockOnBackspace)).toBeNull()
  })
})

describe("splitChecklistOnEnter", () => {
  it("splits a non-empty checklist item into a second unchecked checklist item", () => {
    const state = selectText(
      makeState([{ type: "checklist_item", attrs: { checked: true }, content: [{ type: "text", text: "Done task" }] }]),
      5,
    )

    const next = requireValue(
      runCommand(state, splitChecklistOnEnter),
      "Expected Enter to split checklist item",
    )

    expect(
      Array.from({ length: next.doc.childCount }, (_, idx) => ({
        type: next.doc.child(idx).type.name,
        checked: next.doc.child(idx).attrs.checked,
      })),
    ).toEqual([
      { type: "checklist_item", checked: true },
      { type: "checklist_item", checked: false },
    ])
  })

  it("exits an empty checklist item back to a plain paragraph", () => {
    const state = selectText(
      makeState([{ type: "checklist_item", attrs: { checked: false } }]),
      1,
    )

    const next = requireValue(
      runCommand(state, splitChecklistOnEnter),
      "Expected Enter on empty checklist to convert to paragraph",
    )

    expect(Array.from({ length: next.doc.childCount }, (_, idx) => next.doc.child(idx).type.name)).toEqual([
      "paragraph",
    ])
  })

  it("inserts an unchecked checklist above at offset 0 while preserving checked on the existing item", () => {
    const state = selectText(
      makeState([{ type: "checklist_item", attrs: { checked: true }, content: [{ type: "text", text: "Done" }] }]),
      1,
    )

    const next = requireValue(runCommand(state, splitChecklistOnEnter), "Expected checklist insert above")

    expect(
      Array.from({ length: next.doc.childCount }, (_, idx) => ({
        type: next.doc.child(idx).type.name,
        checked: next.doc.child(idx).attrs.checked,
        text: next.doc.child(idx).textContent,
      })),
    ).toEqual([
      { type: "checklist_item", checked: false, text: "" },
      { type: "checklist_item", checked: true, text: "Done" },
    ])
  })

  it("splits a range selection inside a single checklist item and ignores cross-block selections", () => {
    const ranged = selectText(
      makeState([{ type: "checklist_item", attrs: { checked: true }, content: [{ type: "text", text: "Done task" }] }]),
      5,
      9,
    )

    const split = requireValue(runCommand(ranged, splitChecklistOnEnter), "Expected range checklist split")

    const crossBlock = selectText(
      makeState([
        { type: "checklist_item", attrs: { checked: true }, content: [{ type: "text", text: "Item" }] },
        { type: "paragraph", content: [{ type: "text", text: "Next" }] },
      ]),
      3,
      9,
    )

    expect(
      Array.from({ length: split.doc.childCount }, (_, idx) => ({
        checked: split.doc.child(idx).attrs.checked,
        text: split.doc.child(idx).textContent,
      })),
    ).toEqual([
      { checked: true, text: "Done" },
      { checked: false, text: "k" },
    ])
    expect(runCommand(crossBlock, splitChecklistOnEnter)).toBeNull()
  })
})

describe("createEditorPlugins", () => {
  it("builds a plugin stack that attaches cleanly to an EditorState", () => {
    const plugins = createEditorPlugins()
    const state = makeState([{ type: "paragraph", content: [{ type: "text", text: "Ready" }] }])

    expect(plugins.length).toBeGreaterThan(0)
    expect(state.plugins.length).toBe(plugins.length)
  })

  it("binds Mod-z, Mod-Shift-z, and Mod-y to ProseMirror history undo and redo", () => {
    const initial = makeState([{ type: "paragraph" }])
    const edited = initial.apply(initial.tr.insertText("Draft", 1))
    const undone = requireState(dispatchKeyDown(edited, { key: "z", modKey: true }))
    const redoneShiftZ = requireState(dispatchKeyDown(undone, { key: "z", shiftKey: true, modKey: true }))
    const undoneAgain = requireState(dispatchKeyDown(redoneShiftZ, { key: "z", modKey: true }))
    const redoneY = requireState(dispatchKeyDown(undoneAgain, { key: "y", modKey: true }))

    expect({
      undone: undone.doc.child(0).textContent,
      redoneShiftZ: redoneShiftZ.doc.child(0).textContent,
      redoneY: redoneY.doc.child(0).textContent,
    }).toEqual({
      undone: "",
      redoneShiftZ: "Draft",
      redoneY: "Draft",
    })
  })

  it("triggers Markdown inputRules via handleTextInput for headings, quote, checklist, divider, and code", () => {
    const h1 = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: "#" }] }]), 2), " "),
    )

    const h2 = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: "##" }] }]), 3), " "),
    )

    const quote = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: ">" }] }]), 2), " "),
    )

    const checklist = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: "[]" }] }]), 3), " "),
    )

    const hr = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: "--" }] }]), 3), "-"),
    )

    const code = requireState(
      dispatchTextInput(selectText(makeState([{ type: "paragraph", content: [{ type: "text", text: "``" }] }]), 3), "`"),
    )

    expect({
      h1: [h1.doc.child(0).type.name, h1.doc.child(0).attrs.level],
      h2: [h2.doc.child(0).type.name, h2.doc.child(0).attrs.level],
      quote: quote.doc.child(0).type.name,
      checklist: [checklist.doc.child(0).type.name, checklist.doc.child(0).attrs.checked],
      hr: [hr.doc.child(0).type.name, hr.doc.child(1).type.name],
      code: [code.doc.child(0).type.name, code.doc.child(0).attrs.language],
    }).toEqual({
      h1: ["heading", 1],
      h2: ["heading", 2],
      quote: "blockquote",
      checklist: ["checklist_item", false],
      hr: ["horizontal_rule", "paragraph"],
      code: ["code_block", "TypeScript"],
    })
  })
})

describe("rangeAllowsMark", () => {
  it("returns true for prose ranges and false for code blocks", () => {
    const prose = makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])
    const code = makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "x" }] }])

    expect(rangeAllowsMark(prose.doc, 1, 6, proseMirrorSchema.marks.link)).toBe(true)
    expect(rangeAllowsMark(code.doc, 1, 2, proseMirrorSchema.marks.link)).toBe(false)
  })
})

describe("inspectSelectionMarks", () => {
  it("inspects active marks and link href across non-empty prose selections", () => {
    const state = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Effect",
              marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://effect.website" } }],
            },
          ],
        },
      ]),
      1,
      7,
    )

    expect(inspectSelectionMarks(state)).toEqual({
      from: 1,
      to: 7,
      marks: ["bold"],
      linkHref: "https://effect.website",
    })
  })
})

describe("findLinkRunAtCursor", () => {
  it("expands across adjacent multi-mark children sharing the same link href", () => {
    const state = makeState([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Read ", marks: [{ type: "link", attrs: { href: "https://effect.website" } }] },
          {
            type: "text",
            text: "Effect",
            marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://effect.website" } }],
          },
        ],
      },
    ])

    expect(findLinkRunAtCursor(state.doc.resolve(8))).toEqual({
      from: 1,
      to: 12,
      href: "https://effect.website",
    })
  })
})

describe("inspectActiveLink", () => {
  it("returns the full link range and href when the caret rests inside a link", () => {
    const state = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Read " },
            {
              type: "text",
              text: "Effect",
              marks: [{ type: "link", attrs: { href: "https://effect.website" } }],
            },
            { type: "text", text: " docs" },
          ],
        },
      ]),
      9,
    )

    expect(inspectActiveLink(state)).toEqual({
      from: 6,
      to: 12,
      href: "https://effect.website",
    })
  })

  it("returns null outside a link or when the selection is non-empty", () => {
    const base = makeState([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Read " },
          {
            type: "text",
            text: "Effect",
            marks: [{ type: "link", attrs: { href: "https://effect.website" } }],
          },
        ],
      },
    ])

    expect(inspectActiveLink(selectText(base, 2))).toBeNull()
    expect(inspectActiveLink(selectText(base, 6, 12))).toBeNull()
  })
})

describe("insertHardBreak", () => {
  it("inserts a hard_break on Shift-Enter inside textblocks and ignores code blocks", () => {
    const prose = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Line" }] }]),
      5,
    )

    const updated = requireValue(runCommand(prose, insertHardBreak), "Expected Shift-Enter hard_break")

    expect(updated.doc.child(0).child(1).type.name).toBe("hard_break")

    const code = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "a" }] }]),
      2,
    )

    expect(runCommand(code, insertHardBreak)).toBeNull()
  })
})

describe("indentCodeBlock", () => {
  it("inserts two spaces inside a code_block and ignores paragraphs", () => {
    const code = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "x" }] }]),
      1,
    )

    const indented = requireValue(runCommand(code, indentCodeBlock), "Expected indented code block")

    expect(indented.doc.child(0).textContent).toBe("  x")

    const prose = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "x" }] }]),
      1,
    )

    expect(runCommand(prose, indentCodeBlock)).toBeNull()
  })

  it("indents every selected line in a code_block without deleting text and ignores cross-block ranges", () => {
    const multiLine = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "a\nb\nc" }] }]),
      1,
      4,
    )

    const indented = requireValue(runCommand(multiLine, indentCodeBlock), "Expected multi-line indent")

    const crossBlock = selectText(
      makeState([
        { type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "a" }] },
        { type: "paragraph", content: [{ type: "text", text: "b" }] },
      ]),
      1,
      5,
    )

    expect(indented.doc.child(0).textContent).toBe("  a\n  b\nc")
    expect(runCommand(crossBlock, indentCodeBlock)).toBeNull()
  })
})

describe("outdentCodeBlock", () => {
  it("removes up to two leading spaces on the current code line", () => {
    const code = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "  const a = 1" }] }]),
      5,
    )

    const outdented = requireValue(runCommand(code, outdentCodeBlock), "Expected outdented code block")

    expect(outdented.doc.child(0).textContent).toBe("const a = 1")
  })

  it("outdents when the caret is at column 0 or column 1 of an indented line", () => {
    const base = makeState([
      { type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "  first\n  second" }] },
    ])

    const atCol0 = requireValue(runCommand(selectText(base, 1), outdentCodeBlock), "Expected col 0 outdent")
    const atCol1 = requireValue(runCommand(selectText(base, 2), outdentCodeBlock), "Expected col 1 outdent")
    const line2Col0 = requireValue(runCommand(selectText(base, 9), outdentCodeBlock), "Expected line 2 col 0 outdent")

    expect({
      atCol0: atCol0.doc.child(0).textContent,
      atCol1: atCol1.doc.child(0).textContent,
      line2Col0: line2Col0.doc.child(0).textContent,
    }).toEqual({
      atCol0: "first\n  second",
      atCol1: "first\n  second",
      line2Col0: "  first\nsecond",
    })
  })
})

describe("handleContainerEnter", () => {
  it("inserts hard_break on Enter inside callout and exits to paragraph on double Enter", () => {
    const start = selectText(
      makeState([{ type: "callout", content: [{ type: "text", text: "First line" }] }]),
      11,
    )

    const withBreak = requireValue(runCommand(start, handleContainerEnter), "Expected line break inside callout")

    expect({
      childCount: withBreak.doc.childCount,
      blockType: withBreak.doc.child(0).type.name,
      hasBreak: withBreak.doc.child(0).lastChild?.type.name === "hard_break",
    }).toEqual({
      childCount: 1,
      blockType: "callout",
      hasBreak: true,
    })

    const exited = requireValue(runCommand(withBreak, handleContainerEnter), "Expected double Enter to exit callout")

    expect({
      blockTypes: [exited.doc.child(0).type.name, exited.doc.child(1).type.name],
      calloutEndedWithBreak: exited.doc.child(0).lastChild?.type.name === "hard_break",
    }).toEqual({
      blockTypes: ["callout", "paragraph"],
      calloutEndedWithBreak: false,
    })
  })

  it("exits empty callout or blockquote to a plain paragraph on Enter", () => {
    const quote = selectText(makeState([{ type: "blockquote" }]), 1)
    const exited = requireValue(runCommand(quote, handleContainerEnter), "Expected unwrap to paragraph")

    expect(exited.doc.childCount).toBe(1)
    expect(exited.doc.child(0).type.name).toBe("paragraph")
  })

  it("ignores cross-block selections spanning out of a callout or blockquote", () => {
    const crossBlock = selectText(
      makeState([
        { type: "callout", content: [{ type: "text", text: "Note" }] },
        { type: "paragraph", content: [{ type: "text", text: "Body" }] },
      ]),
      3,
      9,
    )

    expect(runCommand(crossBlock, handleContainerEnter)).toBeNull()
  })
})

describe("exitCodeBlockOnTrailingEnter", () => {
  it("exits code_block to a trailing paragraph when pressing Enter on a trailing blank line", () => {
    const withBlankLines = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "x\n\n" }] }]),
      4,
    )

    const exited = requireValue(runCommand(withBlankLines, exitCodeBlockOnTrailingEnter), "Expected code_block exit")

    expect([exited.doc.child(0).type.name, exited.doc.child(1).type.name]).toEqual([
      "code_block",
      "paragraph",
    ])
    expect(exited.doc.child(0).textContent).toBe("x")
  })
})

describe("exitBlockBelow", () => {
  it("exits code_block to a paragraph below on Mod-Enter", () => {
    const singleCode = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "const x = 1" }] }]),
      5,
    )

    const modExited = requireValue(runCommand(singleCode, exitBlockBelow), "Expected Mod-Enter exit")

    expect([modExited.doc.child(0).type.name, modExited.doc.child(1).type.name]).toEqual([
      "code_block",
      "paragraph",
    ])
  })
})

describe("appendParagraphOnArrowDown", () => {
  it("appends a paragraph on ArrowDown only when on the last visual line of a non-paragraph last block", () => {
    const multiCode = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "a\nb" }] }]),
      2,
    )

    expect(runCommand(multiCode, appendParagraphOnArrowDown)).toBeNull()

    const onLastLine = selectText(multiCode, 4)
    const appended = requireValue(runCommand(onLastLine, appendParagraphOnArrowDown), "Expected appended paragraph")

    expect([appended.doc.child(0).type.name, appended.doc.child(1).type.name]).toEqual([
      "code_block",
      "paragraph",
    ])
  })
})
