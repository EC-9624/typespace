import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { DecorationSet } from "prosemirror-view"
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

describe("createChecklistNodeView", () => {
  it("toggles checked state on click for mouse and keyboard activation", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const node = proseMirrorSchema.nodes.checklist_item!.create({ checked: false })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [node]),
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

  it("syncs visual attributes when update() receives a modified checklist_item", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const initialNode = proseMirrorSchema.nodes.checklist_item!.create({ checked: false })
    const updatedNode = proseMirrorSchema.nodes.checklist_item!.create({ checked: true })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [initialNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(initialNode, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")

    const accepted = nodeView.update?.(updatedNode, [], DecorationSet.empty)

    expect(accepted).toBe(true)
    expect(root.getAttribute("data-checked")).toBe("true")
    expect(checkbox?.getAttribute("aria-checked")).toBe("true")

    nodeView.destroy?.()
  })
})
