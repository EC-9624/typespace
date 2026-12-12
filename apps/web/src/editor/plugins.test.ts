import { describe, expect, it } from "@effect/vitest"
import { type Command, EditorState, TextSelection } from "prosemirror-state"
import { type BlockNode, TypespaceDoc } from "@typespace/shared/domain/document"
import {
  appendParagraphOnArrowDown,
  applyHeadingTrigger,
  applyHorizontalRuleTrigger,
  createEditorPlugins,
  detectSlashQuery,
  exitBlockBelow,
  exitCodeBlockOnTrailingEnter,
  findActiveTopLevelBlock,
  handleContainerEnter,
  indentCodeBlock,
  insertHardBreak,
  inspectActiveLink,
  inspectSelectionMarks,
  outdentCodeBlock,
  resetBlockOnBackspace,
  splitChecklistOnEnter,
} from "./plugins.ts"
import { proseMirrorSchema } from "./schema.ts"

function makeState(content: ReadonlyArray<BlockNode>): EditorState {
  const doc = TypespaceDoc.make({
    type: "doc",
    content: [...content],
  })

  return EditorState.create({
    schema: proseMirrorSchema,
    doc: proseMirrorSchema.nodeFromJSON(doc),
    plugins: [...createEditorPlugins()],
  })
}

function selectText(state: EditorState, from: number, to = from): EditorState {
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
}

function runCommand(state: EditorState, command: Command): EditorState | null {
  const results: Array<EditorState> = []

  command(state, (tr) => {
    results.push(state.apply(tr))
  })

  return results[0] ?? null
}

function requireValue<A>(value: A | null, message: string): A {
  if (value === null) {
    throw new Error(message)
  }

  return value
}

describe("applyHeadingTrigger", () => {
  it("converts a paragraph into a heading with a generated id and removes trigger text", () => {
    const state = makeState([{ type: "paragraph", content: [{ type: "text", text: "## " }] }])
    const tr = requireValue(applyHeadingTrigger(state, 1, 4, 2), "Expected heading trigger transaction")
    const next = state.apply(tr)
    const block = next.doc.child(0)

    expect({
      type: block.type.name,
      level: block.attrs.level,
      id: block.attrs.id,
      text: block.textContent,
    }).toEqual({
      type: "heading",
      level: 2,
      id: "h-1",
      text: "",
    })
  })
})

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
      block: { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "Title" }] },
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
})

describe("createEditorPlugins", () => {
  it("builds a plugin stack that attaches cleanly to an EditorState", () => {
    const plugins = createEditorPlugins()
    const state = makeState([{ type: "paragraph", content: [{ type: "text", text: "Ready" }] }])

    expect(plugins.length).toBeGreaterThan(0)
    expect(state.plugins.length).toBe(plugins.length)
  })
})

describe("detectSlashQuery", () => {
  it("detects slash queries in prose and ignores them inside code blocks", () => {
    const prose = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello /img" }] }]),
      11,
    )

    const code = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "/img" }] }]),
      5,
    )

    expect(detectSlashQuery(prose)).toEqual({
      query: "img",
      from: 7,
      to: 11,
      blockIndex: 0,
    })
    expect(detectSlashQuery(code)).toBeNull()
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

describe("findActiveTopLevelBlock", () => {
  it("reports the active top-level block metadata", () => {
    const state = selectText(
      makeState([
        { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "Top" }] },
        { type: "paragraph" },
      ]),
      6,
    )

    expect(findActiveTopLevelBlock(state)).toEqual({
      index: 1,
      pos: 5,
      nodeSize: 2,
      kind: "paragraph",
      blockCount: 2,
      isEmpty: true,
    })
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
