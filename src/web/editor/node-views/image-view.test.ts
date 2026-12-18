import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState, type Transaction } from "prosemirror-state"
import { DecorationSet } from "prosemirror-view"
import { proseMirrorSchema } from "../schema.ts"
import {
  FakeDomElement,
  findDescendant,
  installFakeDom,
  installFakeFileReader,
  makeFakeHost,
} from "../test-helpers.ts"
import { createImageNodeView } from "./image-view.ts"
import { type NodeViewClients } from "./shared.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

function makeImageDocState(attrs: { readonly src: string; readonly caption: string; readonly widthPct: number }) {
  const imageNode = proseMirrorSchema.nodes.image_block.create(attrs)

  const state = EditorState.create({
    schema: proseMirrorSchema,
    doc: proseMirrorSchema.nodes.doc.create(null, [imageNode]),
  })

  return { imageNode, state }
}

function makeFileList(file: File): FileList {
  return {
    length: 1,
    item: (index: number) => (index === 0 ? file : null),
    0: file,
    [Symbol.iterator]: () => [file].values(),
  }
}

function makePointerEvent(
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: { readonly button?: number; readonly clientX?: number; readonly pointerId?: number },
): Event {
  const event = new Event(type, { cancelable: true, bubbles: true })

  Object.assign(event, {
    button: init.button ?? 0,
    clientX: init.clientX ?? 0,
    pointerId: init.pointerId ?? 1,
  })

  return event
}

function makeKeyEvent(init: {
  readonly key: string
  readonly isComposing?: boolean
  readonly keyCode?: number
}): Event {
  const event = new Event("keydown", { cancelable: true, bubbles: true })

  Object.assign(event, {
    key: init.key,
    isComposing: init.isComposing ?? false,
    keyCode: init.keyCode ?? 0,
  })

  return event
}

interface DeferredBox<T> {
  resolve: ((value: T) => void) | null
}

function createDeferred<T>() {
  const box: DeferredBox<T> = { resolve: null }

  const promise = new Promise<T>((resolve) => {
    box.resolve = resolve
  })

  return {
    promise,
    resolve: (value: T) => {
      box.resolve?.(value)
    },
  }
}

describe("createImageNodeView", () => {
  it("renders caption input, safe img src, and Replace/Remove controls for uploaded images", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "Editorial frame",
      widthPct: 80,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const img = findDescendant(root, (el) => el.tagName === "img")
    const captionInput = findDescendant(root, (el) => el.getAttribute("aria-label") === "Image caption")
    const replaceBtn = findDescendant(root, (el) => el.textContent === "Replace")
    const removeBtn = findDescendant(root, (el) => el.getAttribute("aria-label") === "Remove image")

    expect({
      imgSrc: img?.getAttribute("src"),
      captionDisplay: captionInput?.style.display,
      captionValue: captionInput?.value,
      hasReplaceBtn: replaceBtn !== null,
      hasRemoveBtn: removeBtn !== null,
    }).toEqual({
      imgSrc: "https://example.com/photo.png",
      captionDisplay: "block",
      captionValue: "Editorial frame",
      hasReplaceBtn: true,
      hasRemoveBtn: true,
    })

    removeBtn?.dispatchEvent(new Event("click"))
    expect(fake.getState().doc.child(0).type.name).toBe("paragraph")

    nodeView.destroy?.()
  })

  it("renders minimal idle image placeholder and toggles inline link bar cleanly", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({ src: "", caption: "", widthPct: 100 })
    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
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

  it("delegates file upload through injected NodeViewClients and applies returned publicUrl deterministically", async () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    restoreHooks.push(installFakeFileReader("data:image/png;base64,AAAA"))

    const uploadStarted = createDeferred<void>()
    const uploadResult = createDeferred<string | null>()
    const uploadedCommitted = createDeferred<string>()
    const uploadedFiles: Array<string> = []

    const clients: NodeViewClients = {
      uploadImage: (file) => {
        uploadedFiles.push(file.name)
        uploadStarted.resolve(undefined)

        return uploadResult.promise
      },
    }

    const fixture = makeImageDocState({ src: "", caption: "", widthPct: 100 })
    const fake = makeFakeHost(env.viewDom, fixture.state)

    const observingHost = {
      dom: fake.host.dom,
      get state() {
        return fake.host.state
      },
      dispatch: (tr: Transaction) => {
        fake.host.dispatch(tr)
        const src = fake.getState().doc.child(0).attrs.src

        if (src === "/media/ws-1/uploaded.png") {
          uploadedCommitted.resolve(src)
        }
      },
    }

    const nodeView = createImageNodeView(fixture.imageNode, observingHost, () => 0, clients)
    const root = env.rootElement()
    const fileInput = findDescendant(root, (el) => el.tagName === "input" && el.type === "file")
    const pngFile = new File([new Uint8Array([1, 2, 3])], "sketch.png", { type: "image/png" })

    if (!fileInput) {
      throw new Error("Expected file input element")
    }

    fileInput.files = makeFileList(pngFile)
    fileInput.dispatchEvent(new Event("change"))

    await uploadStarted.promise
    const previewSrc = fake.getState().doc.child(0).attrs.src

    uploadResult.resolve("/media/ws-1/uploaded.png")
    const committedSrc = await uploadedCommitted.promise

    expect(uploadedFiles).toEqual(["sketch.png"])
    expect(previewSrc).toBe("data:image/png;base64,AAAA")
    expect(committedSrc).toBe("/media/ws-1/uploaded.png")

    nodeView.destroy?.()
  })

  it("refuses to render unsafe image src values loaded from persisted documents", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "data:image/svg+xml;base64,PHN2Zz4=",
      caption: "Untrusted",
      widthPct: 100,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const img = findDescendant(root, (el) => el.tagName === "img")

    expect(img?.getAttribute("src")).toBeNull()
    expect(img?.style.display).toBe("none")

    nodeView.destroy?.()
  })

  it("handles resize drag with pointerId filtering, negative bleed margins, blur finish, and destroy cleanup", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "",
      widthPct: 100,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const rightHandle = findDescendant(root, (el) => el.getAttribute("data-resize-handle") === "right")

    if (!rightHandle) {
      throw new Error("Expected right resize handle")
    }

    rightHandle.dispatchEvent(makePointerEvent("pointerdown", { button: 2, clientX: 100, pointerId: 1 }))
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 200, pointerId: 1 }))
    expect(root.style.width).toBe("100%")

    rightHandle.dispatchEvent(makePointerEvent("pointerdown", { button: 0, clientX: 100, pointerId: 7 }))
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 500, pointerId: 99 }))
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 168, pointerId: 7 }))

    expect({
      width: root.style.width,
      marginLeft: root.style.marginLeft,
      marginRight: root.style.marginRight,
    }).toEqual({
      width: "114%",
      marginLeft: "-7%",
      marginRight: "-7%",
    })

    window.dispatchEvent(new Event("blur"))
    expect(fake.getState().doc.child(0).attrs.widthPct).toBe(114)

    nodeView.destroy?.()
  })

  it("cleans up an active resize drag on destroy without committing after unmount", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "",
      widthPct: 80,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const rightHandle = findDescendant(root, (el) => el.getAttribute("data-resize-handle") === "right")

    if (!rightHandle) {
      throw new Error("Expected right resize handle")
    }

    rightHandle.dispatchEvent(makePointerEvent("pointerdown", { button: 0, clientX: 100, pointerId: 1 }))
    nodeView.destroy?.()
    window.dispatchEvent(makePointerEvent("pointermove", { clientX: 250, pointerId: 1 }))
    window.dispatchEvent(makePointerEvent("pointerup", { pointerId: 1 }))

    expect(fake.getState().doc.child(0).attrs.widthPct).toBe(80)
  })

  it("skips no-op dispatches on keyboard and dblclick resize when width is already at target", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "",
      widthPct: 100,
    })

    const dispatches = { count: 0 }
    const fake = makeFakeHost(env.viewDom, fixture.state)

    const countingHost = {
      dom: fake.host.dom,
      get state() {
        return fake.host.state
      },
      dispatch: (tr: Transaction) => {
        dispatches.count += 1
        fake.host.dispatch(tr)
      },
    }

    const nodeView = createImageNodeView(fixture.imageNode, countingHost, () => 0)
    const root = env.rootElement()
    const rightHandle = findDescendant(root, (el) => el.getAttribute("data-resize-handle") === "right")

    if (!rightHandle) {
      throw new Error("Expected right resize handle")
    }

    rightHandle.dispatchEvent(new Event("dblclick", { cancelable: true }))
    rightHandle.dispatchEvent(makeKeyEvent({ key: "0" }))
    expect(dispatches.count).toBe(0)

    rightHandle.dispatchEvent(makeKeyEvent({ key: "Home" }))
    expect(dispatches.count).toBe(1)
    expect(fake.getState().doc.child(0).attrs.widthPct).toBe(42)

    nodeView.destroy?.()
  })

  it("does not intercept Enter or Escape during IME composition in URL or caption inputs", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "Initial",
      widthPct: 100,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const urlInput = findDescendant(root, (el) => el.getAttribute("aria-label") === "Image URL")
    const captionInput = findDescendant(root, (el) => el.getAttribute("aria-label") === "Image caption")

    if (!urlInput || !captionInput) {
      throw new Error("Expected URL and caption inputs")
    }

    urlInput.value = "https://example.com/next.png"
    const urlImeEnter = makeKeyEvent({ key: "Enter", isComposing: true })
    const urlImeEscape = makeKeyEvent({ key: "Escape", isComposing: true })
    urlInput.dispatchEvent(urlImeEnter)
    urlInput.dispatchEvent(urlImeEscape)

    captionInput.value = "Updated"
    const captionImeEnter = makeKeyEvent({ key: "Enter", isComposing: true })
    captionInput.dispatchEvent(captionImeEnter)

    expect({
      urlEnterPrevented: urlImeEnter.defaultPrevented,
      urlEscapePrevented: urlImeEscape.defaultPrevented,
      captionEnterPrevented: captionImeEnter.defaultPrevented,
      src: fake.getState().doc.child(0).attrs.src,
      caption: fake.getState().doc.child(0).attrs.caption,
    }).toEqual({
      urlEnterPrevented: false,
      urlEscapePrevented: false,
      captionEnterPrevented: false,
      src: "https://example.com/photo.png",
      caption: "Initial",
    })

    nodeView.destroy?.()
  })

  it("rejects unsafe URLs with an alert and applies valid image URLs on Enter", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({ src: "", caption: "", widthPct: 100 })
    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const urlInput = findDescendant(root, (el) => el.getAttribute("aria-label") === "Image URL")
    const alertEl = findDescendant(root, (el) => el.getAttribute("role") === "alert")

    if (!urlInput || !alertEl) {
      throw new Error("Expected URL input and alert element")
    }

    urlInput.value = "javascript:alert(1)"
    urlInput.dispatchEvent(makeKeyEvent({ key: "Enter" }))

    const rejected = {
      src: fake.getState().doc.child(0).attrs.src,
      hidden: alertEl.classList.contains("hidden"),
      text: alertEl.textContent,
    }

    urlInput.value = "https://example.com/valid.png"
    urlInput.dispatchEvent(makeKeyEvent({ key: "Enter" }))

    expect(rejected).toEqual({
      src: "",
      hidden: false,
      text: "Use a valid https://, http://, /, or data:image/ URL.",
    })
    expect(fake.getState().doc.child(0).attrs.src).toBe("https://example.com/valid.png")
    expect(alertEl.classList.contains("hidden")).toBe(true)

    nodeView.destroy?.()
  })

  it("keeps role=alert errors visible outside emptyControls when dropping invalid files on filled images", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const fixture = makeImageDocState({
      src: "https://example.com/photo.png",
      caption: "",
      widthPct: 100,
    })

    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const alertEl = findDescendant(root, (el) => el.getAttribute("role") === "alert")
    const fileInput = findDescendant(root, (el) => el.tagName === "input" && el.type === "file")
    const emptyControls = fileInput?.parentElement ?? null
    const frame = root.childNodes[0]

    if (!alertEl || !frame) {
      throw new Error("Expected alert element and image frame")
    }

    const svgFile = new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" })
    const dropEvent = new Event("drop", { cancelable: true })

    Object.assign(dropEvent, {
      dataTransfer: { files: makeFileList(svgFile) },
    })

    frame.dispatchEvent(dropEvent)

    expect({
      insideEmptyControls: emptyControls?.contains(alertEl) ?? false,
      ariaLive: alertEl.getAttribute("aria-live"),
      hidden: alertEl.classList.contains("hidden"),
      text: alertEl.textContent,
    }).toEqual({
      insideEmptyControls: false,
      ariaLive: null,
      hidden: false,
      text: "Unsupported image type. Use JPEG, PNG, WebP, AVIF, or GIF.",
    })

    nodeView.destroy?.()
  })

  it("cancels an in-flight upload when Replace is clicked or external src changes via update()", async () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    restoreHooks.push(installFakeFileReader("data:image/png;base64,OLD"))

    const uploadStarted = createDeferred<void>()
    const uploadResult = createDeferred<string | null>()

    const clients: NodeViewClients = {
      uploadImage: () => {
        uploadStarted.resolve(undefined)

        return uploadResult.promise
      },
    }

    const fixture = makeImageDocState({ src: "", caption: "", widthPct: 100 })
    const fake = makeFakeHost(env.viewDom, fixture.state)
    const nodeView = createImageNodeView(fixture.imageNode, fake.host, () => 0, clients)
    const root = env.rootElement()
    const fileInput = findDescendant(root, (el) => el.tagName === "input" && el.type === "file")
    const pngFile = new File([new Uint8Array([1])], "old.png", { type: "image/png" })

    if (!fileInput) {
      throw new Error("Expected file input")
    }

    fileInput.files = makeFileList(pngFile)
    fileInput.dispatchEvent(new Event("change"))
    await uploadStarted.promise

    const externalNode = proseMirrorSchema.nodes.image_block.create({
      src: "https://example.com/external.png",
      caption: "",
      widthPct: 100,
    })

    fake.host.dispatch(fake.host.state.tr.replaceWith(0, fake.host.state.doc.content.size, externalNode))
    nodeView.update?.(externalNode, [], DecorationSet.empty)

    uploadResult.resolve("/media/ws-1/stale.png")
    await Promise.resolve()
    await Promise.resolve()

    expect(fake.getState().doc.child(0).attrs.src).toBe("https://example.com/external.png")

    nodeView.destroy?.()
  })

  it("ignores attr updates and removal when getPos returns undefined or points to a non-image node", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const paragraphNode = proseMirrorSchema.nodes.paragraph.create(null, [
      proseMirrorSchema.text("Keep me"),
    ])

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc.create(null, [paragraphNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)

    const imageNode = proseMirrorSchema.nodes.image_block.create({
      src: "https://example.com/photo.png",
      caption: "",
      widthPct: 100,
    })

    const nodeView = createImageNodeView(imageNode, fake.host, () => 0)
    const root = env.rootElement()
    const removeBtn = findDescendant(root, (el) => el.getAttribute("aria-label") === "Remove image")
    const replaceBtn = findDescendant(root, (el) => el.textContent === "Replace")

    replaceBtn?.dispatchEvent(new Event("click"))
    removeBtn?.dispatchEvent(new Event("click"))

    expect(fake.getState().doc.child(0).type.name).toBe("paragraph")
    expect(fake.getState().doc.child(0).textContent).toBe("Keep me")

    const detachedView = createImageNodeView(imageNode, fake.host, () => undefined)
    const detachedRoot = env.created.findLast((el) => el instanceof FakeDomElement && el.tagName === "figure")

    const detachedRemove = detachedRoot
      ? findDescendant(detachedRoot, (el) => el.getAttribute("aria-label") === "Remove image")
      : null

    detachedRemove?.dispatchEvent(new Event("click"))
    expect(fake.getState().doc.child(0).textContent).toBe("Keep me")

    nodeView.destroy?.()
    detachedView.destroy?.()
  })
})
