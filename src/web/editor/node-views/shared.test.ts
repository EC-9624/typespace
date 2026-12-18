import { afterEach, describe, expect, it } from "@effect/vitest"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import { installControlledFileReader, installFakeDom, installFakeFileReader } from "../test-helpers.ts"
import {
  type NodeViewClients,
  clampImageWidth,
  createSvgIcon,
  defaultLocalNodeViewClients,
  el,
  isImeComposingKey,
  readFileAsDataUrl,
  uploadImageWithPreview,
  validateImageFile,
} from "./shared.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("defaultLocalNodeViewClients", () => {
  it("returns null for local image uploads", async () => {
    const uploadResult = await defaultLocalNodeViewClients.uploadImage(
      new File(["bytes"], "photo.png", { type: "image/png" }),
    )

    expect(uploadResult).toBeNull()
  })
})

describe("clampImageWidth", () => {
  it("clamps below 42 and above 114", () => {
    expect(clampImageWidth(20)).toBe(42)
    expect(clampImageWidth(150)).toBe(114)
  })

  it("magnetically snaps widths within 3 percent of 100", () => {
    expect([97, 103, 96, 104].map(clampImageWidth)).toEqual([100, 100, 96, 104])
  })

  it("falls back to 100 for non-finite numbers", () => {
    expect(clampImageWidth(Number.NaN)).toBe(100)
    expect(clampImageWidth(Number.POSITIVE_INFINITY)).toBe(100)
  })
})

describe("createSvgIcon", () => {
  it("builds a namespaced SVG DOM tree with custom size and strokeWidth", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    createSvgIcon("check", { size: 11, strokeWidth: 2.5 })
    const svg = env.rootElement()

    expect({
      ns: svg.namespaceURI,
      tag: svg.tagName,
      width: svg.getAttribute("width"),
      strokeWidth: svg.getAttribute("stroke-width"),
    }).toEqual({
      ns: "http://www.w3.org/2000/svg",
      tag: "svg",
      width: "11",
      strokeWidth: "2.5",
    })

    expect(
      svg.childNodes.map((child) => ({
        ns: child.namespaceURI,
        tag: child.tagName,
        attrs: Object.fromEntries(child.attributes),
      })),
    ).toEqual([
      {
        ns: "http://www.w3.org/2000/svg",
        tag: "path",
        attrs: { d: "M20 6 9 17l-5-5" },
      },
    ])
  })

  it("creates namespaced DOM nodes for all five SVG primitive types", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    createSvgIcon("checklist")
    const checklist = env.rootElement()
    const moreStartIndex = env.created.length
    createSvgIcon("more")
    const more = env.created[moreStartIndex]

    expect(checklist.childNodes.map((child) => child.tagName)).toEqual([
      "rect",
      "polyline",
      "line",
      "rect",
      "line",
    ])
    expect(Object.fromEntries(more?.childNodes[0]?.attributes ?? [])).toEqual({
      cx: "12",
      cy: "12",
      r: "1",
      fill: "currentColor",
    })
  })
})

describe("el", () => {
  it("builds an element with className, text, attrs, props, and children", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const child = el("span", { text: "Label" })

    el(
      "button",
      {
        className: "btn",
        attrs: { "aria-label": "Action" },
        props: { type: "button", title: "Run" },
      },
      child,
    )

    const button = env.created[1]

    expect({
      tag: button?.tagName,
      className: button?.className,
      ariaLabel: button?.getAttribute("aria-label"),
      type: button?.type,
      title: button?.title,
      childText: button?.childNodes[0]?.textContent,
    }).toEqual({
      tag: "button",
      className: "btn",
      ariaLabel: "Action",
      type: "button",
      title: "Run",
      childText: "Label",
    })
  })
})

describe("isImeComposingKey", () => {
  it("returns true for active IME composition or keyCode 229 and false otherwise", () => {
    expect(isImeComposingKey({ isComposing: true, keyCode: 65 })).toBe(true)
    expect(isImeComposingKey({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isImeComposingKey({ isComposing: false, keyCode: 13 })).toBe(false)
  })
})

describe("validateImageFile", () => {
  it("accepts supported non-empty image files within the size limit", () => {
    const valid = new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" })

    expect(validateImageFile(valid)).toBeNull()
  })

  it("rejects unsupported mime types and invalid file sizes", () => {
    const svg = new File(["<svg/>"], "icon.svg", { type: "image/svg+xml" })
    const empty = new File([], "empty.png", { type: "image/png" })
    const oversized = new File([new Uint8Array(MAX_MEDIA_BYTE_SIZE + 1)], "huge.png", { type: "image/png" })

    expect(validateImageFile(svg)).toContain("Unsupported image type")
    expect(validateImageFile(empty)).toBe("Image file is empty.")
    expect(validateImageFile(oversized)).toContain("10MB upload limit")
  })
})

describe("readFileAsDataUrl", () => {
  it("resolves with the FileReader string result when onload succeeds", async () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,ZmFrZQ=="))

    const dataUrl = await readFileAsDataUrl(new File(["fake"], "fake.png", { type: "image/png" }))

    expect(dataUrl).toBe("data:image/png;base64,ZmFrZQ==")
  })

  it("rejects when FileReader fails or returns a non-string result", async () => {
    restoreHooks.push(installFakeFileReader(null))

    await expect(
      readFileAsDataUrl(new File(["bad"], "bad.png", { type: "image/png" })),
    ).rejects.toThrow("Failed to read image file")
  })

  it("aborts FileReader and rejects when the AbortSignal fires", async () => {
    const controlled = installControlledFileReader()
    restoreHooks.push(controlled.restore)

    const controller = new AbortController()
    const promise = readFileAsDataUrl(new File(["img"], "img.png", { type: "image/png" }), controller.signal)

    controller.abort()

    await expect(promise).rejects.toThrow("Image file read aborted")
    expect(controlled.abortCount()).toBe(1)
  })
})

describe("uploadImageWithPreview", () => {
  it("applies preview dataUrl then swaps in publicUrl when still current", async () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,PREVIEW"))

    const calls: Array<string> = []
    const clients: NodeViewClients = { uploadImage: async () => "/media/ws-1/pic.png" }
    const file = new File([new Uint8Array([1])], "pic.png", { type: "image/png" })

    await uploadImageWithPreview(file, clients, {
      onPreview: (url) => calls.push(`preview:${url}`),
      isStillCurrent: () => true,
      onUploaded: (publicUrl, previewUrl) => calls.push(`uploaded:${publicUrl}:${previewUrl}`),
    })

    expect(calls).toEqual([
      "preview:data:image/png;base64,PREVIEW",
      "uploaded:/media/ws-1/pic.png:data:image/png;base64,PREVIEW",
    ])
  })

  it("skips onPreview and uploadImage when isStillCurrent is already false before preview", async () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,STALE"))

    const calls: Array<string> = []

    const clients: NodeViewClients = {
      uploadImage: async () => {
        calls.push("upload")

        return "/media/ws-1/stale.png"
      },
    }

    const file = new File([new Uint8Array([1])], "stale.png", { type: "image/png" })

    await uploadImageWithPreview(file, clients, {
      onPreview: () => calls.push("preview"),
      isStillCurrent: () => false,
      onUploaded: (publicUrl) => calls.push(`uploaded:${publicUrl}`),
    })

    expect(calls).toEqual([])
  })

  it("skips onUploaded when isStillCurrent turns false during upload or publicUrl is unsafe", async () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,PREVIEW"))

    const state = { current: true }
    const uploaded: Array<string> = []

    const file = new File([new Uint8Array([1])], "pic.png", { type: "image/png" })

    await uploadImageWithPreview(
      file,
      {
        uploadImage: async () => {
          state.current = false

          return "/media/ws-1/late.png"
        },
      },
      {
        onPreview: () => {},
        isStillCurrent: () => state.current,
        onUploaded: (publicUrl) => uploaded.push(publicUrl),
      },
    )

    await uploadImageWithPreview(
      file,
      { uploadImage: async () => "data:image/svg+xml,<svg/>" },
      {
        onPreview: () => {},
        isStillCurrent: () => true,
        onUploaded: (publicUrl) => uploaded.push(publicUrl),
      },
    )

    expect(uploaded).toEqual([])
  })

  it("exits silently without calling onError when aborted during FileReader read", async () => {
    const controlled = installControlledFileReader()
    restoreHooks.push(controlled.restore)

    const controller = new AbortController()
    const events: Array<string> = []

    const run = uploadImageWithPreview(
      new File([new Uint8Array([1])], "pic.png", { type: "image/png" }),
      {
        uploadImage: async () => {
          events.push("upload")

          return "/media/ws-1/pic.png"
        },
      },
      {
        signal: controller.signal,
        onPreview: () => events.push("preview"),
        onUploaded: () => events.push("uploaded"),
        onError: () => events.push("error"),
      },
    )

    controller.abort()
    await run

    expect(events).toEqual([])
    expect(controlled.abortCount()).toBe(1)
  })

  it("invokes onError without calling uploadImage when FileReader fails", async () => {
    restoreHooks.push(installFakeFileReader(null))

    const events: Array<string> = []

    const clients: NodeViewClients = {
      uploadImage: async () => {
        events.push("upload")

        return "/media/ws-1/never.png"
      },
    }

    await uploadImageWithPreview(new File(["bad"], "bad.png", { type: "image/png" }), clients, {
      onPreview: () => events.push("preview"),
      onUploaded: () => events.push("uploaded"),
      onError: () => events.push("error"),
    })

    expect(events).toEqual(["error"])
  })

  it("forwards handlers.signal to clients.uploadImage", async () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,PREVIEW"))

    const receivedSignals: Array<AbortSignal | undefined> = []
    const controller = new AbortController()

    const clients: NodeViewClients = {
      uploadImage: async (_file, signal) => {
        receivedSignals.push(signal)

        return "/media/ws-1/sig.png"
      },
    }

    await uploadImageWithPreview(
      new File([new Uint8Array([1])], "sig.png", { type: "image/png" }),
      clients,
      {
        signal: controller.signal,
        onPreview: () => {},
        onUploaded: () => {},
      },
    )

    expect(receivedSignals).toEqual([controller.signal])
  })
})
