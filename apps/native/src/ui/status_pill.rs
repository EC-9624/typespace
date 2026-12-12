use gpui::{Div, Hsla, ParentElement, SharedString, Styled, div, prelude::FluentBuilder, px};

use crate::icons::{Icon, icon};
use crate::theme::ThemePalette;
use crate::theme_tokens::RADIUS_PILL;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatusTone {
    Muted,
    Accent,
    Danger,
}

pub fn status_tone_color(tone: StatusTone, palette: ThemePalette) -> Hsla {
    match tone {
        StatusTone::Muted => palette.ink_muted,
        StatusTone::Accent => palette.accent,
        StatusTone::Danger => palette.danger,
    }
}

/// Quiet header status pill for transient save, sync, connection, and conflict indicators.
pub fn status_pill(
    label: impl Into<SharedString>,
    leading: Option<Icon>,
    tone: StatusTone,
    palette: ThemePalette,
) -> Div {
    let color = status_tone_color(tone, palette);
    div()
        .flex()
        .items_center()
        .gap_1()
        .rounded(px(RADIUS_PILL))
        .text_xs()
        .text_color(color)
        .when_some(leading, |el, kind| el.child(icon(kind, px(12.), color)))
        .child(label.into())
}

#[cfg(test)]
mod tests {
    use super::{StatusTone, status_tone_color};
    use crate::theme::ThemePalette;

    #[test]
    fn status_tones_resolve_to_semantic_palette_colors() {
        let palette = ThemePalette::light();
        assert_eq!(
            status_tone_color(StatusTone::Muted, palette),
            palette.ink_muted
        );
        assert_eq!(
            status_tone_color(StatusTone::Accent, palette),
            palette.accent
        );
        assert_eq!(
            status_tone_color(StatusTone::Danger, palette),
            palette.danger
        );
    }
}
