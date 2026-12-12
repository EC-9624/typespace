import { describe, expect, it } from "@effect/vitest"
import {
  COLOR_TOKEN_ENTRIES,
  DESIGN_TOKENS,
  buildDesignTokensContract,
  formatCssColor,
  formatGpuiColor,
} from "./tokens.ts"

describe("COLOR_TOKEN_ENTRIES", () => {
  it("lists all 22 unified color tokens in canonical order", () => {
    expect(COLOR_TOKEN_ENTRIES.map((entry) => entry.key)).toEqual([
      "canvas",
      "sidebar",
      "elevated",
      "subtle",
      "subtleHover",
      "border",
      "borderStrong",
      "ink",
      "ink2",
      "inkMuted",
      "accent",
      "accentSoft",
      "highlight",
      "codeBg",
      "codeBlockBg",
      "bubbleBg",
      "bubbleInk",
      "bubbleHover",
      "bubbleBorder",
      "scrim",
      "selection",
      "danger",
    ])
  })

  it("maps every entry to a --ed-* CSS variable and snake_case Rust field", () => {
    expect(COLOR_TOKEN_ENTRIES.every((entry) => entry.cssVar.startsWith("--ed-"))).toBe(true)
    expect(COLOR_TOKEN_ENTRIES.every((entry) => /^[a-z0-9_]+$/.test(entry.rustField))).toBe(true)
  })
})

describe("DESIGN_TOKENS", () => {
  it("defines identical token keys for light and dark themes", () => {
    const expectedKeys = COLOR_TOKEN_ENTRIES.map((entry) => entry.key)

    expect(Object.keys(DESIGN_TOKENS.themes.light.colors)).toEqual(expectedKeys)
    expect(Object.keys(DESIGN_TOKENS.themes.dark.colors)).toEqual(expectedKeys)
  })

  it("defines canonical layout, radii, and motion metrics", () => {
    expect(DESIGN_TOKENS.layout).toEqual({
      sidebarWidth: 248,
      headerHeight: 44,
      canvasMaxWidth: 680,
      iconSize: 14,
      iconStrokeWidth: 1.8,
    })
    expect(DESIGN_TOKENS.radii).toEqual({ sm: 6, md: 8, lg: 10, xl: 12, pill: 999 })
    expect(DESIGN_TOKENS.motionMs).toEqual({ hover: 120, popIn: 130, sidebar: 220 })
  })

  it("defines canonical typography scales", () => {
    expect(DESIGN_TOKENS.typography.pageTitle.size).toBe(38)
    expect(DESIGN_TOKENS.typography.body.size).toBe(16)
    expect(DESIGN_TOKENS.typography.code.size).toBe(13)
  })
})

describe("formatCssColor", () => {
  it("formats opaque colors as uppercase #RRGGBB hex", () => {
    expect(formatCssColor(DESIGN_TOKENS.themes.light.colors.canvas)).toBe("#FAF9F6")
    expect(formatCssColor(DESIGN_TOKENS.themes.dark.colors.canvas)).toBe("#111215")
  })

  it("formats translucent colors as rgba(r, g, b, a)", () => {
    expect(formatCssColor(DESIGN_TOKENS.themes.light.colors.accentSoft)).toBe(
      "rgba(200, 90, 50, 0.11)",
    )
    expect(formatCssColor(DESIGN_TOKENS.themes.dark.colors.scrim)).toBe("rgba(0, 0, 0, 0.5)")
  })
})

describe("formatGpuiColor", () => {
  it("formats opaque colors as GPUI rgb(0xRRGGBB)", () => {
    expect(formatGpuiColor(DESIGN_TOKENS.themes.light.colors.accent)).toBe("rgb(0xC85A32)")
    expect(formatGpuiColor(DESIGN_TOKENS.themes.dark.colors.accent)).toBe("rgb(0xE07A5F)")
  })

  it("formats translucent colors as GPUI rgba(0xRRGGBBAA)", () => {
    expect(formatGpuiColor(DESIGN_TOKENS.themes.light.colors.selection)).toBe("rgba(0xC85A3230)")
    expect(formatGpuiColor(DESIGN_TOKENS.themes.dark.colors.highlight)).toBe("rgba(0xD99B4C3D)")
    expect(formatGpuiColor(DESIGN_TOKENS.themes.dark.colors.scrim)).toBe("rgba(0x00000080)")
  })
})

describe("buildDesignTokensContract", () => {
  it("serializes both themes with css, gpui, and rgba values", () => {
    const contract = buildDesignTokensContract()

    expect(contract.themes.light.colors.canvas).toEqual({
      cssVar: "--ed-canvas",
      rustField: "canvas",
      css: "#FAF9F6",
      gpui: "rgb(0xFAF9F6)",
      rgba: { r: 250, g: 249, b: 246, a: 1 },
    })
    expect(contract.themes.dark.colors.accentSoft).toEqual({
      cssVar: "--ed-accent-soft",
      rustField: "accent_soft",
      css: "rgba(224, 122, 95, 0.16)",
      gpui: "rgba(0xE07A5F29)",
      rgba: { r: 224, g: 122, b: 95, a: 0.16 },
    })
    expect(contract.layout.sidebarWidth).toBe(248)
  })
})
