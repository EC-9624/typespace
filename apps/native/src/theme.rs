use gpui::{Hsla, rgb, rgba};
use serde::{Deserialize, Serialize};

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

/// Exact Typespace semantic color tokens mirroring `packages/shared/src/styles/tokens.css`.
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
    pub fn light() -> Self {
        Self {
            mode: ThemeMode::Light,
            canvas: rgb(0xFAF9F6).into(),
            sidebar: rgb(0xF5F3EE).into(),
            elevated: rgb(0xFFFFFF).into(),
            subtle: rgb(0xF1EFEA).into(),
            subtle_hover: rgb(0xE9E6DF).into(),
            border: rgb(0xE8E5DE).into(),
            border_strong: rgb(0xD5D1C7).into(),
            ink: rgb(0x1A1917).into(),
            ink_2: rgb(0x625F58).into(),
            ink_muted: rgb(0x9D9990).into(),
            accent: rgb(0xC85A32).into(),
            highlight: rgb(0xF3E6C8).into(),
            code_bg: rgb(0xEFECE6).into(),
            code_block_bg: rgb(0xF4F2EC).into(),
            bubble_bg: rgb(0x1A1917).into(),
            bubble_ink: rgb(0xFAF9F6).into(),
            bubble_hover: rgba(0xFFFFFF1F).into(),
            bubble_border: rgba(0xFFFFFF17).into(),
            scrim: rgba(0x1A191724).into(),
            selection: rgba(0xC85A3230).into(),
            danger: rgb(0xC85A32).into(),
        }
    }

    pub fn dark() -> Self {
        Self {
            mode: ThemeMode::Dark,
            canvas: rgb(0x111215).into(),
            sidebar: rgb(0x141519).into(),
            elevated: rgb(0x1A1C22).into(),
            subtle: rgb(0x171920).into(),
            subtle_hover: rgb(0x21242E).into(),
            border: rgb(0x22252E).into(),
            border_strong: rgb(0x323745).into(),
            ink: rgb(0xEDEDEF).into(),
            ink_2: rgb(0x989CA8).into(),
            ink_muted: rgb(0x5C606E).into(),
            accent: rgb(0xE07A5F).into(),
            highlight: rgba(0xD99B4C3D).into(),
            code_bg: rgb(0x20232D).into(),
            code_block_bg: rgb(0x15171E).into(),
            bubble_bg: rgb(0x20232C).into(),
            bubble_ink: rgb(0xF3F4F6).into(),
            bubble_hover: rgba(0xFFFFFF1C).into(),
            bubble_border: rgba(0xFFFFFF1A).into(),
            scrim: rgba(0x00000080).into(),
            selection: rgba(0xE07A5F3D).into(),
            danger: rgb(0xE07A5F).into(),
        }
    }

    pub fn ui_font(&self) -> &'static str {
        ".SystemUIFont"
    }

    pub fn mono_font(&self) -> &'static str {
        "Menlo"
    }
}
