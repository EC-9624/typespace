use gpui::Hsla;
use serde::{Deserialize, Serialize};

use crate::theme_tokens::{ThemeColors, dark_colors, light_colors};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    Light,
    Dark,
}

impl ThemeMode {
    pub fn toggle(self) -> Self {
        match self {
            Self::Light => Self::Dark,
            Self::Dark => Self::Light,
        }
    }

    pub fn palette(self) -> ThemePalette {
        match self {
            Self::Light => ThemePalette::light(),
            Self::Dark => ThemePalette::dark(),
        }
    }
}

/// Exact Typespace semantic color tokens generated from `packages/shared/src/design/tokens.ts`.
#[derive(Clone, Copy, Debug)]
pub struct ThemePalette {
    pub mode: ThemeMode,
    pub canvas: Hsla,
    pub sidebar: Hsla,
    pub elevated: Hsla,
    pub subtle: Hsla,
    pub subtle_hover: Hsla,
    pub border: Hsla,
    pub border_strong: Hsla,
    pub ink: Hsla,
    pub ink_2: Hsla,
    pub ink_muted: Hsla,
    pub accent: Hsla,
    #[allow(dead_code)]
    pub accent_soft: Hsla,
    pub highlight: Hsla,
    pub code_bg: Hsla,
    pub code_block_bg: Hsla,
    pub bubble_bg: Hsla,
    pub bubble_ink: Hsla,
    pub bubble_hover: Hsla,
    pub bubble_border: Hsla,
    pub scrim: Hsla,
    pub selection: Hsla,
    pub danger: Hsla,
}

impl ThemePalette {
    fn from_colors(mode: ThemeMode, colors: ThemeColors) -> Self {
        Self {
            mode,
            canvas: colors.canvas,
            sidebar: colors.sidebar,
            elevated: colors.elevated,
            subtle: colors.subtle,
            subtle_hover: colors.subtle_hover,
            border: colors.border,
            border_strong: colors.border_strong,
            ink: colors.ink,
            ink_2: colors.ink_2,
            ink_muted: colors.ink_muted,
            accent: colors.accent,
            accent_soft: colors.accent_soft,
            highlight: colors.highlight,
            code_bg: colors.code_bg,
            code_block_bg: colors.code_block_bg,
            bubble_bg: colors.bubble_bg,
            bubble_ink: colors.bubble_ink,
            bubble_hover: colors.bubble_hover,
            bubble_border: colors.bubble_border,
            scrim: colors.scrim,
            selection: colors.selection,
            danger: colors.danger,
        }
    }

    pub fn light() -> Self {
        Self::from_colors(ThemeMode::Light, light_colors())
    }

    pub fn dark() -> Self {
        Self::from_colors(ThemeMode::Dark, dark_colors())
    }

    pub fn ui_font(&self) -> &'static str {
        ".SystemUIFont"
    }

    pub fn mono_font(&self) -> &'static str {
        "Menlo"
    }
}

#[cfg(test)]
mod tests {
    use super::{ThemeMode, ThemePalette};
    use crate::theme_tokens::{CANVAS_MAX_WIDTH, HEADER_HEIGHT, SIDEBAR_WIDTH};

    #[test]
    fn palettes_preserve_mode_and_distinct_surfaces() {
        let light = ThemePalette::light();
        let dark = ThemePalette::dark();

        assert_eq!(light.mode, ThemeMode::Light);
        assert_eq!(dark.mode, ThemeMode::Dark);
        assert_ne!(light.canvas, dark.canvas);
        assert_ne!(light.accent_soft, dark.accent_soft);
        assert_eq!(ThemeMode::Light.toggle(), ThemeMode::Dark);
        assert_eq!(ThemeMode::Dark.toggle(), ThemeMode::Light);
    }

    #[test]
    fn generated_layout_constants_match_design_system() {
        assert_eq!(SIDEBAR_WIDTH, 248.0);
        assert_eq!(HEADER_HEIGHT, 44.0);
        assert_eq!(CANVAS_MAX_WIDTH, 680.0);
    }
}
