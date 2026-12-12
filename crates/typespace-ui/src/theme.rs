use std::ops::Deref;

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
    colors: ThemeColors,
}

impl Deref for ThemePalette {
    type Target = ThemeColors;

    fn deref(&self) -> &Self::Target {
        &self.colors
    }
}

impl ThemePalette {
    pub fn light() -> Self {
        Self {
            mode: ThemeMode::Light,
            colors: light_colors(),
        }
    }

    pub fn dark() -> Self {
        Self {
            mode: ThemeMode::Dark,
            colors: dark_colors(),
        }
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
