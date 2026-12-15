import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { proseMirrorSchema } from "../schema.ts"
import { findDescendant, installFakeDom, installFakeFileReader, makeFakeHost } from "../test-helpers.ts"
import { createImageNodeView } from "./image-view.ts"
import { type NodeViewClients } from "./shared.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("createImageNodeView", () => {
  it("renders caption input and Replace button for uploaded images", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const imageNode = proseMirrorSchema.nodes.image_block!.create({
      src: "https://example.com/photo.png",
      caption: "Editorial frame",
      widthPct: 80,
    })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [imageNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createImageNodeView(imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const captionInput = findDescendant(root, (el) => el.getAttribute("aria-label") === "Image caption")
    const replaceBtn = findDescendant(root, (el) => el.textContent === "Replace")
    const removeBtn = findDescendant(root, (el) => el.getAttribute("aria-label") === "Remove image")

    expect({
      captionDisplay: captionInput?.style.display,
      captionValue: captionInput?.value,
      replaceDisplay: replaceBtn?.style.display,
      hasRemoveBtn: removeBtn !== null,
    }).toEqual({
      captionDisplay: "block",
      captionValue: "Editorial frame",
      replaceDisplay: "",
      hasRemoveBtn: true,
    })

    removeBtn?.dispatchEvent(new Event("click"))
    expect(fake.getState().doc.child(0).type.name).toBe("paragraph")

    nodeView.destroy?.()
  })

  it("renders minimal idle image placeholder and toggles inline link bar cleanly", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const emptyImageNode = proseMirrorSchema.nodes.image_block!.create({
      src: "",
      caption: "",
      widthPct: 100,
    })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [emptyImageNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createImageNodeView(emptyImageNode, fake.host, () => 0)
    const root = env.rootElement()
    const pasteLinkBtn = findDescendant(root, (el) => el.textContent === "Paste link")
    const cancelBtn = findDescendant(root, (el) => el.getAttribute("aria-label") === "Cancel image link")
    const idleRow = pasteLinkBtn ? findDescendant(root, (el) => el.childNodes.includes(pasteLinkBtn)) : null
    const urlRow = cancelBtn ? findDescendant(root, (el) => el.childNodes.includes(cancelBtn)) : null

    expect({ idle: idleRow?.style.display, url: urlRow?.style.display }).toEqual({
      idle: "flex",
      url: "none",
    })

    pasteLinkBtn?.dispatchEvent(new Event("click"))

    expect({ idle: idleRow?.style.display, url: urlRow?.style.display }).toEqual({
      idle: "none",
      url: "flex",
    })

    cancelBtn?.dispatchEvent(new Event("click"))

    expect({ idle: idleRow?.style.display, url: urlRow?.style.display }).toEqual({
      idle: "flex",
      url: "none",
    })

    nodeView.destroy?.()
  })

  it("delegates file upload through injected NodeViewClients and applies returned publicUrl", async () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    restoreHooks.push(installFakeFileReader("data:image/png;base64,AAAA"))

    const uploadedFiles: Array<string> = []

    const clients: NodeViewClients = {
      uploadImage: async (file) => {
        uploadedFiles.push(file.name)

        return "/media/ws-1/uploaded.png"
      },
    }

    const emptyImageNode = proseMirrorSchema.nodes.image_block!.create({
      src: "",
      caption: "",
      widthPct: 100,
    })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [emptyImageNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createImageNodeView(emptyImageNode, fake.host, () => 0, clients)
    const root = env.rootElement()
    const fileInput = findDescendant(root, (el) => el.tagName === "input" && el.type === "file")
    const pngFile = new File([new Uint8Array([1, 2, 3])], "sketch.png", { type: "image/png" })

    if (fileInput) {
      const mockFileList: FileList = {
        length: 1,
        item: (index: number) => (index === 0 ? pngFile : null),
        0: pngFile,
        [Symbol.iterator]: () => [pngFile].values(),
      }

      fileInput.files = mockFileList
      fileInput.dispatchEvent(new Event("change"))
    }

    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(uploadedFiles).toEqual(["sketch.png"])
    expect(fake.getState().doc.child(0).attrs.src).toBe("/media/ws-1/uploaded.png")

    nodeView.destroy?.()
  })

  it("refuses to render unsafe image src values loaded from persisted documents", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const unsafeImageNode = proseMirrorSchema.nodes.image_block!.create({
      src: "data:image/svg+xml;base64,PHN2Zz4=",
      caption: "Untrusted",
      widthPct: 100,
    })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [unsafeImageNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createImageNodeView(unsafeImageNode, fake.host, () => 0)
    const root = env.rootElement()
    const img = findDescendant(root, (el) => el.tagName === "img")

    expect(img?.getAttribute("src")).toBeNull()
    expect(img?.style.display).toBe("none")

    nodeView.destroy?.()
  })
})
