use gpui::{
    App, Hsla, IntoElement, ParentElement, RenderOnce, SharedString, Styled, Window, div,
    prelude::FluentBuilder, px,
};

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

/// Encapsulated quiet header status pill (`RenderOnce`) for transient save, sync,
/// connection, and conflict indicators.
#[derive(IntoElement)]
pub struct StatusPill {
    label: SharedString,
    leading: Option<Icon>,
    tone: StatusTone,
    palette: ThemePalette,
}

/// Build an encapsulated header status pill.
pub fn status_pill(
    label: impl Into<SharedString>,
    leading: Option<Icon>,
    tone: StatusTone,
    palette: ThemePalette,
) -> StatusPill {
    StatusPill::new(label, palette)
        .maybe_icon(leading)
        .tone(tone)
}

impl StatusPill {
    pub fn new(label: impl Into<SharedString>, palette: ThemePalette) -> Self {
        Self {
            label: label.into(),
            leading: None,
            tone: StatusTone::Muted,
            palette,
        }
    }

    pub fn icon(mut self, kind: Icon) -> Self {
        self.leading = Some(kind);
        self
    }

    pub fn maybe_icon(mut self, kind: Option<Icon>) -> Self {
        self.leading = kind;
        self
    }

    pub fn tone(mut self, tone: StatusTone) -> Self {
        self.tone = tone;
        self
    }
}

impl RenderOnce for StatusPill {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let color = status_tone_color(self.tone, self.palette);
        div()
            .flex()
            .items_center()
            .gap_1()
            .rounded(px(RADIUS_PILL))
            .text_xs()
            .text_color(color)
            .when_some(self.leading, |el, kind| el.child(icon(kind, px(12.), color)))
            .child(self.label)
    }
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
