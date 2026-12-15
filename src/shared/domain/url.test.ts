import { describe, expect, it } from "@effect/vitest"
import { isSafeImageUrl, isSafeLinkHref, normalizeLinkHref } from "./url.ts"

describe("isSafeLinkHref", () => {
  it("allows http, https, mailto, tel, hash, and single-slash relative links", () => {
    expect([
      isSafeLinkHref("https://effect.website"),
      isSafeLinkHref("http://localhost:3001/notes"),
      isSafeLinkHref("mailto:hi@typespace.dev"),
      isSafeLinkHref("tel:+15551234567"),
      isSafeLinkHref("/notes/1"),
      isSafeLinkHref("./sibling"),
      isSafeLinkHref("../parent"),
      isSafeLinkHref("#section-1"),
    ]).toEqual([true, true, true, true, true, true, true, true])
  })

  it("rejects executable, data, protocol-relative, and obfuscated schemes", () => {
    expect([
      isSafeLinkHref(""),
      isSafeLinkHref("javascript:alert(1)"),
      isSafeLinkHref("  JaVa\nScRiPt:alert(1)"),
      isSafeLinkHref("vbscript:msgbox(1)"),
      isSafeLinkHref("data:text/html,<script>"),
      isSafeLinkHref("blob:https://example.com/123"),
      isSafeLinkHref("ftp://example.com/file"),
      isSafeLinkHref("//evil.example.com/phish"),
    ]).toEqual([false, false, false, false, false, false, false, false])
  })
})

describe("normalizeLinkHref", () => {
  it("preserves explicit safe protocols, relative paths, and prepends https:// for bare domains", () => {
    expect({
      https: normalizeLinkHref("https://typespace.dev"),
      mailto: normalizeLinkHref("mailto:hi@typespace.dev"),
      relative: normalizeLinkHref("/docs/guide"),
      hash: normalizeLinkHref("#heading"),
      bare: normalizeLinkHref("effect.website/docs"),
      blank: normalizeLinkHref("   "),
    }).toEqual({
      https: "https://typespace.dev",
      mailto: "mailto:hi@typespace.dev",
      relative: "/docs/guide",
      hash: "#heading",
      bare: "https://effect.website/docs",
      blank: "",
    })
  })

  it("rejects disallowed schemes and protocol-relative URLs", () => {
    expect([
      normalizeLinkHref("javascript:void(0)"),
      normalizeLinkHref("  vbscript:msgbox(1)"),
      normalizeLinkHref("data:text/html,<script>"),
      normalizeLinkHref("ftp://example.com/file"),
      normalizeLinkHref("//evil.example.com/path"),
    ]).toEqual([null, null, null, null, null])
  })
})

describe("isSafeImageUrl", () => {
  it("accepts http(s), relative paths, and raster base64 data:image URLs", () => {
    expect([
      isSafeImageUrl("https://cdn.example.com/photo.png"),
      isSafeImageUrl("http://localhost:3000/img.jpg"),
      isSafeImageUrl("/media/123"),
      isSafeImageUrl("  data:image/png;base64,abc123  "),
      isSafeImageUrl("data:image/webp;base64,abc123"),
    ]).toEqual([true, true, true, true, true])
  })

  it("rejects empty strings, SVG data URLs, protocol-relative URLs, and unsafe schemes", () => {
    expect([
      isSafeImageUrl("   "),
      isSafeImageUrl("javascript:alert(1)"),
      isSafeImageUrl("data:text/html,<script>"),
      isSafeImageUrl("data:image/svg+xml;base64,PHN2Zz4="),
      isSafeImageUrl("data:image/svg+xml,<svg/>"),
      isSafeImageUrl("blob:https://example.com/abc"),
      isSafeImageUrl("//cdn.evil.com/pixel.png"),
      isSafeImageUrl("ftp://example.com/file.png"),
    ]).toEqual([false, false, false, false, false, false, false, false])
  })
})
