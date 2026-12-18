import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { DecorationSet, type ViewMutationRecord } from "prosemirror-view"
import { proseMirrorSchema } from "../schema.ts"
import { findDescendant, installFakeDom, makeFakeHost } from "../test-helpers.ts"
import { createChecklistNodeView } from "./checklist-view.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

function makeChecklistNode(checked: boolean, text?: string) {
  return proseMirrorSchema.nodes.checklist_item.create(
    { checked },
    text ? [proseMirrorSchema.text(text)] : undefined,
  )
}

function makeMutation(type: "attributes" | "childList", target: EventTarget): ViewMutationRecord {
  return Object.assign(Object.create(null), { type, target })
}

describe("createChecklistNodeView", () => {
  it("toggles checked state on click for mouse and keyboard activation", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const node = makeChecklistNode(false, "Buy milk")

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [node]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(node, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")

    checkbox?.dispatchEvent(new Event("click"))

    const checkedNode = fake.getState().doc.child(0)
    expect(checkedNode.attrs.checked).toBe(true)

    nodeView.update?.(checkedNode, [], DecorationSet.empty)
    checkbox?.dispatchEvent(new Event("click"))
    expect(fake.getState().doc.child(0).attrs.checked).toBe(false)

    nodeView.destroy?.()
  })

  it("syncs visual attributes and rejects non-checklist nodes in update()", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const initialNode = makeChecklistNode(false)
    const updatedNode = makeChecklistNode(true, "Done")
    const paragraphNode = proseMirrorSchema.nodes.paragraph.create()

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [initialNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(initialNode, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")

    expect({
      acceptedChecklist: nodeView.update?.(updatedNode, [], DecorationSet.empty),
      rejectedParagraph: nodeView.update?.(paragraphNode, [], DecorationSet.empty),
      dataChecked: root.getAttribute("data-checked"),
      ariaChecked: checkbox?.getAttribute("aria-checked"),
    }).toEqual({
      acceptedChecklist: true,
      rejectedParagraph: false,
      dataChecked: "true",
      ariaChecked: "true",
    })

    nodeView.destroy?.()
  })

  it("wires aria-labelledby to a unique contentDOM id and falls back to aria-label when empty", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const labeledNode = makeChecklistNode(false, "Ship release")
    const emptyNode = makeChecklistNode(false)

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [labeledNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(labeledNode, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")
    const content = findDescendant(root, (el) => el.getAttribute("data-checklist-content") === "true")
    const contentId = content?.getAttribute("id") ?? ""

    expect({
      hasId: contentId.startsWith("typespace-checklist-content-"),
      labelledBy: checkbox?.getAttribute("aria-labelledby"),
      ariaLabel: checkbox?.getAttribute("aria-label"),
    }).toEqual({
      hasId: true,
      labelledBy: contentId,
      ariaLabel: null,
    })

    nodeView.update?.(emptyNode, [], DecorationSet.empty)

    expect({
      labelledBy: checkbox?.getAttribute("aria-labelledby"),
      ariaLabel: checkbox?.getAttribute("aria-label"),
    }).toEqual({
      labelledBy: null,
      ariaLabel: "Toggle checklist item",
    })

    nodeView.destroy?.()
  })

  it("stops checkboxWrap events and ignores attribute mutations on dom and contentDOM", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const node = makeChecklistNode(false, "Task")

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [node]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(node, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")
    const content = findDescendant(root, (el) => el.getAttribute("data-checklist-content") === "true")

    if (!checkbox || !content) {
      throw new Error("Expected checkbox and contentDOM")
    }

    const checkboxEvent = Object.defineProperty(new Event("click"), "target", { value: checkbox })
    const contentEvent = Object.defineProperty(new Event("click"), "target", { value: content })

    expect({
      stopCheckbox: nodeView.stopEvent?.(checkboxEvent),
      stopContent: nodeView.stopEvent?.(contentEvent),
      ignoreDomAttrs: nodeView.ignoreMutation?.(makeMutation("attributes", root)),
      ignoreContentAttrs: nodeView.ignoreMutation?.(makeMutation("attributes", content)),
      ignoreCheckboxChildList: nodeView.ignoreMutation?.(makeMutation("childList", checkbox)),
      observeContentChildList: nodeView.ignoreMutation?.(makeMutation("childList", content)),
    }).toEqual({
      stopCheckbox: true,
      stopContent: false,
      ignoreDomAttrs: true,
      ignoreContentAttrs: true,
      ignoreCheckboxChildList: true,
      observeContentChildList: false,
    })

    nodeView.destroy?.()
  })

  it("ignores clicks for invalid getPos, non-checklist nodes at pos, and after destroy()", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const paragraphNode = proseMirrorSchema.nodes.paragraph.create(null, [proseMirrorSchema.text("Keep")])
    const checklistNode = makeChecklistNode(false, "Task")

    const paragraphState = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [paragraphNode]),
    })

    const mismatchedFake = makeFakeHost(env.viewDom, paragraphState)
    const mismatchedView = createChecklistNodeView(checklistNode, mismatchedFake.host, () => 0)
    const mismatchedCheckbox = findDescendant(env.rootElement(), (el) => el.getAttribute("role") === "checkbox")

    mismatchedCheckbox?.dispatchEvent(new Event("click"))

    const validState = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [checklistNode]),
    })

    const validFake = makeFakeHost(env.viewDom, validState)
    const destroyedView = createChecklistNodeView(checklistNode, validFake.host, () => 0)
    const destroyedRoot = env.created.findLast((el) => el.getAttribute("data-block") === "checklist")

    const destroyedCheckbox = destroyedRoot
      ? findDescendant(destroyedRoot, (el) => el.getAttribute("role") === "checkbox")
      : null

    destroyedView.destroy?.()
    destroyedCheckbox?.dispatchEvent(new Event("click"))

    expect(mismatchedFake.getState().doc.child(0).type.name).toBe("paragraph")
    expect(validFake.getState().doc.child(0).attrs.checked).toBe(false)

    mismatchedView.destroy?.()
  })
})
