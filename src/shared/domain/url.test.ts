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

  it("rejects executable, data, protocol-relative, and backslash-relative URLs", () => {
    expect([
      isSafeLinkHref(""),
      isSafeLinkHref("javascript:alert(1)"),
      isSafeLinkHref("vbscript:msgbox(1)"),
      isSafeLinkHref("data:text/html,<script>"),
      isSafeLinkHref("blob:https://example.com/123"),
      isSafeLinkHref("ftp://example.com/file"),
      isSafeLinkHref("//evil.example.com/phish"),
      isSafeLinkHref("/\\evil.com"),
      isSafeLinkHref("\\/evil.com"),
    ]).toEqual([false, false, false, false, false, false, false, false, false])
  })

  it("rejects ASCII control characters and spaced or obfuscated schemes", () => {
    expect([
      isSafeLinkHref("  JaVa\nScRiPt:alert(1)"),
      isSafeLinkHref("h t t p s : / / evil.com"),
      isSafeLinkHref("ht\ntps://evil.com"),
      isSafeLinkHref("\u0000https://evil.com"),
      isSafeLinkHref("https://example.com\r\n"),
      isSafeLinkHref("https://example.com\u007f"),
    ]).toEqual([false, false, false, false, false, false])
  })
})

describe("normalizeLinkHref", () => {
  it("preserves explicit safe protocols, relative paths, and prepends https:// for valid bare hosts", () => {
    expect({
      https: normalizeLinkHref("https://typespace.dev"),
      mailto: normalizeLinkHref("mailto:hi@typespace.dev"),
      relative: normalizeLinkHref("/docs/guide"),
      hash: normalizeLinkHref("#heading"),
      bare: normalizeLinkHref("effect.website/docs"),
      bareWithQuery: normalizeLinkHref("example.com/path?a=1#b"),
      localhost: normalizeLinkHref("localhost:3001"),
      blank: normalizeLinkHref("   "),
    }).toEqual({
      https: "https://typespace.dev",
      mailto: "mailto:hi@typespace.dev",
      relative: "/docs/guide",
      hash: "#heading",
      bare: "https://effect.website/docs",
      bareWithQuery: "https://example.com/path?a=1#b",
      localhost: "https://localhost:3001",
      blank: "",
    })
  })

  it("rejects disallowed schemes, protocol-relative URLs, and backslash prefixes", () => {
    expect([
      normalizeLinkHref("javascript:void(0)"),
      normalizeLinkHref("  vbscript:msgbox(1)"),
      normalizeLinkHref("data:text/html,<script>"),
      normalizeLinkHref("ftp://example.com/file"),
      normalizeLinkHref("//evil.example.com/path"),
      normalizeLinkHref("/\\evil.com"),
      normalizeLinkHref("\\evil.com"),
    ]).toEqual([null, null, null, null, null, null, null])
  })

  it("rejects control characters, internal whitespace, and invalid bare hosts", () => {
    expect([
      normalizeLinkHref("hello world"),
      normalizeLinkHref("\u0000"),
      normalizeLinkHref("ht\ntps://example.com"),
      normalizeLinkHref("h t t p s : / / evil.com"),
      normalizeLinkHref("justaword"),
      normalizeLinkHref("example.com:99999"),
    ]).toEqual([null, null, null, null, null, null])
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

  it("rejects empty strings, SVG data URLs, protocol-relative URLs, control chars, and unsafe schemes", () => {
    expect([
      isSafeImageUrl("   "),
      isSafeImageUrl("javascript:alert(1)"),
      isSafeImageUrl("data:text/html,<script>"),
      isSafeImageUrl("data:image/svg+xml;base64,PHN2Zz4="),
      isSafeImageUrl("data:image/svg+xml,<svg/>"),
      isSafeImageUrl("blob:https://example.com/abc"),
      isSafeImageUrl("//cdn.evil.com/pixel.png"),
      isSafeImageUrl("/\\cdn.evil.com/pixel.png"),
      isSafeImageUrl("\u0000https://cdn.example.com/photo.png"),
      isSafeImageUrl("ht\ntps://cdn.example.com/photo.png"),
      isSafeImageUrl("ftp://example.com/file.png"),
    ]).toEqual([false, false, false, false, false, false, false, false, false, false, false])
  })
})
