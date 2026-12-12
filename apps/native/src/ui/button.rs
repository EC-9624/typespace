use gpui::{Div, ElementId, FontWeight, Hsla, InteractiveElement, Stateful, Styled, div, px};

use crate::theme::ThemePalette;
use crate::theme_tokens::RADIUS_SM;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonVariant {
    Ghost,
    Subtle,
    Accent,
    Danger,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ButtonColors {
    pub bg: Option<Hsla>,
    pub border: Option<Hsla>,
    pub text: Hsla,
    pub hover_bg: Hsla,
    pub hover_text: Hsla,
}

pub fn button_colors(variant: ButtonVariant, palette: ThemePalette) -> ButtonColors {
    match variant {
        ButtonVariant::Ghost => ButtonColors {
            bg: None,
            border: None,
            text: palette.ink_2,
            hover_bg: palette.subtle_hover,
            hover_text: palette.ink,
        },
        ButtonVariant::Subtle => ButtonColors {
            bg: Some(palette.subtle),
            border: Some(palette.border),
            text: palette.ink_2,
            hover_bg: palette.subtle_hover,
            hover_text: palette.ink,
        },
        ButtonVariant::Accent => ButtonColors {
            bg: Some(palette.accent),
            border: None,
            text: palette.elevated,
            hover_bg: palette.accent.opacity(0.9),
            hover_text: palette.elevated,
        },
        ButtonVariant::Danger => ButtonColors {
            bg: None,
            border: None,
            text: palette.danger,
            hover_bg: palette.subtle_hover,
            hover_text: palette.danger,
        },
    }
}

/// Composable styled button returning `Stateful<Div>` so `.on_click(...)` and `.child(...)` chain directly.
///
/// Hover styling is configured internally; do not chain an additional `.hover(...)` on the returned element.
pub fn button(
    id: impl Into<ElementId>,
    variant: ButtonVariant,
    palette: ThemePalette,
) -> Stateful<Div> {
    let colors = button_colors(variant, palette);
    let mut el = div()
        .id(id)
        .cursor_pointer()
        .px_2()
        .py_1()
        .rounded(px(RADIUS_SM))
        .flex()
        .items_center()
        .gap_1p5()
        .text_xs()
        .font_weight(FontWeight::MEDIUM)
        .text_color(colors.text)
        .hover(move |s| s.bg(colors.hover_bg).text_color(colors.hover_text));

    if let Some(bg) = colors.bg {
        el = el.bg(bg);
    }
    if let Some(border) = colors.border {
        el = el.border_1().border_color(border);
    }

    el
}

#[cfg(test)]
mod tests {
    use super::{ButtonVariant, button_colors};
    use crate::theme::ThemePalette;

    #[test]
    fn button_variants_map_to_expected_semantic_tokens() {
        let palette = ThemePalette::light();

        let ghost = button_colors(ButtonVariant::Ghost, palette);
        assert_eq!(ghost.bg, None);
        assert_eq!(ghost.border, None);
        assert_eq!(ghost.text, palette.ink_2);
        assert_eq!(ghost.hover_bg, palette.subtle_hover);
        assert_eq!(ghost.hover_text, palette.ink);

        let subtle = button_colors(ButtonVariant::Subtle, palette);
        assert_eq!(subtle.bg, Some(palette.subtle));
        assert_eq!(subtle.border, Some(palette.border));

        let accent = button_colors(ButtonVariant::Accent, palette);
        assert_eq!(accent.bg, Some(palette.accent));
        assert_eq!(accent.text, palette.elevated);

        let danger = button_colors(ButtonVariant::Danger, palette);
        assert_eq!(danger.bg, None);
        assert_eq!(danger.text, palette.danger);
        assert_eq!(danger.hover_text, palette.danger);
    }
}
