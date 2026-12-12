import { afterEach, describe, expect, it } from "@effect/vitest"
import {
  defaultLocalNodeViewClients,
  isImeComposingKey,
  isSafeImageUrl,
  readFileAsDataUrl,
} from "./shared.ts"

const prevFileReader = Object.getOwnPropertyDescriptor(globalThis, "FileReader")

afterEach(() => {
  if (prevFileReader) {
    Object.defineProperty(globalThis, "FileReader", prevFileReader)
  } else {
    Reflect.deleteProperty(globalThis, "FileReader")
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

describe("isImeComposingKey", () => {
  it("returns true for active IME composition or keyCode 229 and false otherwise", () => {
    expect(isImeComposingKey({ isComposing: true, keyCode: 65 })).toBe(true)
    expect(isImeComposingKey({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(isImeComposingKey({ isComposing: false, keyCode: 13 })).toBe(false)
  })
})

describe("isSafeImageUrl", () => {
  it("accepts http(s), relative paths, and data:image URLs", () => {
    expect([
      isSafeImageUrl("https://cdn.example.com/photo.png"),
      isSafeImageUrl("http://localhost:3000/img.jpg"),
      isSafeImageUrl("/media/123"),
      isSafeImageUrl("  data:image/png;base64,abc123  "),
    ]).toEqual([true, true, true, true])
  })

  it("rejects empty strings and unsafe schemes", () => {
    expect([
      isSafeImageUrl("   "),
      isSafeImageUrl("javascript:alert(1)"),
      isSafeImageUrl("data:text/html,<script>"),
      isSafeImageUrl("ftp://example.com/file.png"),
    ]).toEqual([false, false, false, false])
  })
})

describe("readFileAsDataUrl", () => {
  it("resolves with the FileReader string result when onload succeeds", async () => {
    class MockSuccessFileReader {
      result: string | ArrayBuffer | null = null
      error: DOMException | null = null
      onload: (() => void) | null = null
      onerror: (() => void) | null = null

      readAsDataURL() {
        this.result = "data:image/png;base64,ZmFrZQ=="
        this.onload?.()
      }
    }

    Object.defineProperty(globalThis, "FileReader", {
      value: MockSuccessFileReader,
      configurable: true,
      writable: true,
    })

    const dataUrl = await readFileAsDataUrl(new File(["fake"], "fake.png", { type: "image/png" }))

    expect(dataUrl).toBe("data:image/png;base64,ZmFrZQ==")
  })

  it("rejects when FileReader fails or returns a non-string result", async () => {
    class MockErrorFileReader {
      result: string | ArrayBuffer | null = null
      error: DOMException | null = null
      onload: (() => void) | null = null
      onerror: (() => void) | null = null

      readAsDataURL() {
        this.onload?.()
      }
    }

    Object.defineProperty(globalThis, "FileReader", {
      value: MockErrorFileReader,
      configurable: true,
      writable: true,
    })

    await expect(
      readFileAsDataUrl(new File(["bad"], "bad.png", { type: "image/png" })),
    ).rejects.toThrow("Failed to read image file")
  })
})
