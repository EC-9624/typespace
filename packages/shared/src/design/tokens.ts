export interface RgbaColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

export interface ThemeColorTokens {
  readonly canvas: RgbaColor
  readonly sidebar: RgbaColor
  readonly elevated: RgbaColor
  readonly subtle: RgbaColor
  readonly subtleHover: RgbaColor
  readonly border: RgbaColor
  readonly borderStrong: RgbaColor
  readonly ink: RgbaColor
  readonly ink2: RgbaColor
  readonly inkMuted: RgbaColor
  readonly accent: RgbaColor
  readonly accentSoft: RgbaColor
  readonly highlight: RgbaColor
  readonly codeBg: RgbaColor
  readonly codeBlockBg: RgbaColor
  readonly bubbleBg: RgbaColor
  readonly bubbleInk: RgbaColor
  readonly bubbleHover: RgbaColor
  readonly bubbleBorder: RgbaColor
  readonly scrim: RgbaColor
  readonly selection: RgbaColor
  readonly danger: RgbaColor
}

export type ColorTokenKey = keyof ThemeColorTokens

export interface ColorTokenEntry {
  readonly key: ColorTokenKey
  readonly cssVar: string
  readonly rustField: string
}

export interface ThemeShadowTokens {
  readonly shadowPop: string
  readonly shadowDrag: string
}

export interface ThemeTokens {
  readonly colors: ThemeColorTokens
  readonly shadows: ThemeShadowTokens
}

export interface TypographyScale {
  readonly size: number
  readonly lineHeight: number
  readonly weight: number
  readonly trackingEm: number
}

export const COLOR_TOKEN_ENTRIES: ReadonlyArray<ColorTokenEntry> = [
  { key: "canvas", cssVar: "--ed-canvas", rustField: "canvas" },
  { key: "sidebar", cssVar: "--ed-sidebar", rustField: "sidebar" },
  { key: "elevated", cssVar: "--ed-elevated", rustField: "elevated" },
  { key: "subtle", cssVar: "--ed-subtle", rustField: "subtle" },
  { key: "subtleHover", cssVar: "--ed-subtle-hover", rustField: "subtle_hover" },
  { key: "border", cssVar: "--ed-border", rustField: "border" },
  { key: "borderStrong", cssVar: "--ed-border-strong", rustField: "border_strong" },
  { key: "ink", cssVar: "--ed-ink", rustField: "ink" },
  { key: "ink2", cssVar: "--ed-ink-2", rustField: "ink_2" },
  { key: "inkMuted", cssVar: "--ed-ink-muted", rustField: "ink_muted" },
  { key: "accent", cssVar: "--ed-accent", rustField: "accent" },
  { key: "accentSoft", cssVar: "--ed-accent-soft", rustField: "accent_soft" },
  { key: "highlight", cssVar: "--ed-highlight", rustField: "highlight" },
  { key: "codeBg", cssVar: "--ed-code-bg", rustField: "code_bg" },
  { key: "codeBlockBg", cssVar: "--ed-code-block-bg", rustField: "code_block_bg" },
  { key: "bubbleBg", cssVar: "--ed-bubble-bg", rustField: "bubble_bg" },
  { key: "bubbleInk", cssVar: "--ed-bubble-ink", rustField: "bubble_ink" },
  { key: "bubbleHover", cssVar: "--ed-bubble-hover", rustField: "bubble_hover" },
  { key: "bubbleBorder", cssVar: "--ed-bubble-border", rustField: "bubble_border" },
  { key: "scrim", cssVar: "--ed-scrim", rustField: "scrim" },
  { key: "selection", cssVar: "--ed-selection", rustField: "selection" },
  { key: "danger", cssVar: "--ed-danger", rustField: "danger" },
]

export const DESIGN_TOKENS = {
  themes: {
    light: {
      colors: {
        canvas: hex(0xfaf9f6),
        sidebar: hex(0xf5f3ee),
        elevated: hex(0xffffff),
        subtle: hex(0xf1efea),
        subtleHover: hex(0xe9e6df),
        border: hex(0xe8e5de),
        borderStrong: hex(0xd5d1c7),
        ink: hex(0x1a1917),
        ink2: hex(0x625f58),
        inkMuted: hex(0x9d9990),
        accent: hex(0xc85a32),
        accentSoft: rgba(200, 90, 50, 0.11),
        highlight: hex(0xf3e6c8),
        codeBg: hex(0xefece6),
        codeBlockBg: hex(0xf4f2ec),
        bubbleBg: hex(0x1a1917),
        bubbleInk: hex(0xfaf9f6),
        bubbleHover: rgba(255, 255, 255, 0.12),
        bubbleBorder: rgba(255, 255, 255, 0.09),
        scrim: rgba(26, 25, 23, 0.14),
        selection: rgba(200, 90, 50, 0.19),
        danger: hex(0xc85a32),
      },
      shadows: {
        shadowPop:
          "0 12px 32px -8px rgba(24, 22, 18, 0.13), 0 2px 8px -2px rgba(24, 22, 18, 0.06)",
        shadowDrag:
          "0 14px 34px -8px rgba(24, 22, 18, 0.14), 0 0 0 1px var(--ed-border-strong)",
      },
    } satisfies ThemeTokens,
    dark: {
      colors: {
        canvas: hex(0x111215),
        sidebar: hex(0x141519),
        elevated: hex(0x1a1c22),
        subtle: hex(0x171920),
        subtleHover: hex(0x21242e),
        border: hex(0x22252e),
        borderStrong: hex(0x323745),
        ink: hex(0xededef),
        ink2: hex(0x989ca8),
        inkMuted: hex(0x5c606e),
        accent: hex(0xe07a5f),
        accentSoft: rgba(224, 122, 95, 0.16),
        highlight: rgba(217, 155, 76, 0.24),
        codeBg: hex(0x20232d),
        codeBlockBg: hex(0x15171e),
        bubbleBg: hex(0x20232c),
        bubbleInk: hex(0xf3f4f6),
        bubbleHover: rgba(255, 255, 255, 0.11),
        bubbleBorder: rgba(255, 255, 255, 0.1),
        scrim: rgba(0, 0, 0, 0.5),
        selection: rgba(224, 122, 95, 0.24),
        danger: hex(0xe07a5f),
      },
      shadows: {
        shadowPop: "0 18px 42px -8px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.07)",
        shadowDrag: "0 18px 42px -8px rgba(0, 0, 0, 0.62), 0 0 0 1px var(--ed-border-strong)",
      },
    } satisfies ThemeTokens,
  },
  layout: {
    sidebarWidth: 248,
    headerHeight: 44,
    canvasMaxWidth: 680,
    iconSize: 14,
    iconStrokeWidth: 1.8,
  },
  radii: {
    sm: 6,
    md: 8,
    lg: 10,
    xl: 12,
    pill: 999,
  },
  motionMs: {
    hover: 120,
    popIn: 130,
    sidebar: 220,
  },
  typography: {
    pageTitle: { size: 38, lineHeight: 1.15, weight: 700, trackingEm: -0.03 } satisfies TypographyScale,
    heading1: { size: 26, lineHeight: 1.28, weight: 600, trackingEm: -0.022 } satisfies TypographyScale,
    heading2: { size: 20, lineHeight: 1.35, weight: 600, trackingEm: -0.015 } satisfies TypographyScale,
    body: { size: 16, lineHeight: 1.74, weight: 400, trackingEm: 0 } satisfies TypographyScale,
    quote: { size: 18.5, lineHeight: 1.6, weight: 400, trackingEm: 0 } satisfies TypographyScale,
    code: { size: 13, lineHeight: 1.65, weight: 400, trackingEm: 0 } satisfies TypographyScale,
    ui: { size: 12, lineHeight: 1.35, weight: 500, trackingEm: 0 } satisfies TypographyScale,
    groupLabel: { size: 10, lineHeight: 1.35, weight: 600, trackingEm: 0.04 } satisfies TypographyScale,
  },
} as const

export function formatCssColor(color: RgbaColor): string {
  if (color.a >= 1) return `#${formatRgbHex(color)}`

  return `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`
}

export function formatGpuiColor(color: RgbaColor): string {
  if (color.a >= 1) return `rgb(0x${formatRgbHex(color)})`

  const alphaHex = formatByteHex(Math.round(clamp(color.a, 0, 1) * 255))

  return `rgba(0x${formatRgbHex(color)}${alphaHex})`
}

export function buildDesignTokensContract() {
  return {
    themes: {
      light: formatThemeContract(DESIGN_TOKENS.themes.light),
      dark: formatThemeContract(DESIGN_TOKENS.themes.dark),
    },
    layout: DESIGN_TOKENS.layout,
    radii: DESIGN_TOKENS.radii,
    motionMs: DESIGN_TOKENS.motionMs,
    typography: DESIGN_TOKENS.typography,
  }
}

function formatThemeContract(theme: ThemeTokens) {
  return {
    colors: Object.fromEntries(
      COLOR_TOKEN_ENTRIES.map((entry) => {
        const value = theme.colors[entry.key]

        return [
          entry.key,
          {
            cssVar: entry.cssVar,
            rustField: entry.rustField,
            css: formatCssColor(value),
            gpui: formatGpuiColor(value),
            rgba: value,
          },
        ]
      }),
    ),
    shadows: theme.shadows,
  }
}

function hex(value: number): RgbaColor {
  return {
    r: (value >> 16) & 0xff,
    g: (value >> 8) & 0xff,
    b: value & 0xff,
    a: 1,
  }
}

function rgba(r: number, g: number, b: number, a: number): RgbaColor {
  return { r, g, b, a }
}

function formatRgbHex(color: RgbaColor): string {
  return `${formatByteHex(color.r)}${formatByteHex(color.g)}${formatByteHex(color.b)}`
}

function formatByteHex(value: number): string {
  return Math.round(clamp(value, 0, 255)).toString(16).toUpperCase().padStart(2, "0")
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min

  if (value > max) return max

  return value
}
