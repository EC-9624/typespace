use gpui::{Div, Styled, div, px};

use crate::theme::ThemePalette;
use crate::theme_tokens::RADIUS_PILL;

/// Dark transient floating overlay surface (selection bubble, image action pill, undo toast, tooltips).
pub fn floating_pill(palette: ThemePalette) -> Div {
    div()
        .flex()
        .items_center()
        .rounded(px(RADIUS_PILL))
        .bg(palette.bubble_bg)
        .border_1()
        .border_color(palette.bubble_border)
        .text_color(palette.bubble_ink)
        .shadow_md()
}

/// Hairline vertical divider for separating groups inside a dark floating pill.
pub fn floating_pill_divider(palette: ThemePalette) -> Div {
    div().w(px(1.)).h(px(14.)).mx_1().bg(palette.bubble_border)
}
