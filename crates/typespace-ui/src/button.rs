use gpui::{
    AnyElement, App, ClickEvent, ElementId, FontWeight, Hsla, InteractiveElement, IntoElement,
    ParentElement, Pixels, RenderOnce, StatefulInteractiveElement, Styled, Window, div, px,
};

use crate::ClickHandler;
use crate::theme::ThemePalette;
use crate::theme_tokens::RADIUS_SM;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonVariant {
    Ghost,
    Subtle,
    Accent,
    Danger,
    Bubble,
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
        ButtonVariant::Bubble => ButtonColors {
            bg: None,
            border: None,
            text: palette.bubble_ink,
            hover_bg: palette.bubble_hover,
            hover_text: palette.bubble_ink,
        },
    }
}

/// Encapsulated semantic button component (`RenderOnce` + `ParentElement`).
#[derive(IntoElement)]
pub struct Button {
    id: ElementId,
    variant: ButtonVariant,
    palette: ThemePalette,
    full_width: bool,
    justify_between: bool,
    px: Pixels,
    py: Pixels,
    gap: Pixels,
    rounded: Pixels,
    borderless: bool,
    border_color: Option<Hsla>,
    text_color: Option<Hsla>,
    text_size: Option<Pixels>,
    font_weight: FontWeight,
    active: bool,
    disabled: bool,
    on_click: Option<ClickHandler>,
    children: Vec<AnyElement>,
}

/// Build an encapsulated semantic button component.
pub fn button(id: impl Into<ElementId>, variant: ButtonVariant, palette: ThemePalette) -> Button {
    Button::new(id, variant, palette)
}

impl Button {
    pub fn new(id: impl Into<ElementId>, variant: ButtonVariant, palette: ThemePalette) -> Self {
        Self {
            id: id.into(),
            variant,
            palette,
            full_width: false,
            justify_between: false,
            px: px(8.),
            py: px(4.),
            gap: px(6.),
            rounded: px(RADIUS_SM),
            borderless: false,
            border_color: None,
            text_color: None,
            text_size: None,
            font_weight: FontWeight::MEDIUM,
            active: false,
            disabled: false,
            on_click: None,
            children: Vec::new(),
        }
    }

    pub fn full_width(mut self) -> Self {
        self.full_width = true;
        self
    }

    pub fn justify_between(mut self) -> Self {
        self.justify_between = true;
        self
    }

    pub fn px(mut self, value: Pixels) -> Self {
        self.px = value;
        self
    }

    pub fn py(mut self, value: Pixels) -> Self {
        self.py = value;
        self
    }

    pub fn gap(mut self, value: Pixels) -> Self {
        self.gap = value;
        self
    }

    pub fn rounded(mut self, value: Pixels) -> Self {
        self.rounded = value;
        self
    }

    pub fn borderless(mut self) -> Self {
        self.borderless = true;
        self
    }

    pub fn border_color(mut self, color: Hsla) -> Self {
        self.border_color = Some(color);
        self
    }

    pub fn text_color(mut self, color: Hsla) -> Self {
        self.text_color = Some(color);
        self
    }

    pub fn text_size(mut self, size: Pixels) -> Self {
        self.text_size = Some(size);
        self
    }

    pub fn font_weight(mut self, weight: FontWeight) -> Self {
        self.font_weight = weight;
        self
    }

    pub fn active(mut self, active: bool) -> Self {
        self.active = active;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn on_click(
        mut self,
        handler: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_click = Some(Box::new(handler));
        self
    }
}

impl ParentElement for Button {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements);
    }
}

impl RenderOnce for Button {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let colors = button_colors(self.variant, self.palette);
        let text_color = self.text_color.unwrap_or(if self.active && self.variant == ButtonVariant::Bubble {
            self.palette.accent
        } else {
            colors.text
        });
        let hover_text = if self.active && self.variant == ButtonVariant::Bubble {
            text_color
        } else {
            colors.hover_text
        };
        let bg = if self.active {
            Some(colors.hover_bg)
        } else {
            colors.bg
        };
        let border = if self.borderless {
            None
        } else {
            self.border_color.or(colors.border)
        };

        let mut el = div()
            .id(self.id)
            .px(self.px)
            .py(self.py)
            .rounded(self.rounded)
            .flex()
            .items_center()
            .gap(self.gap)
            .font_weight(self.font_weight)
            .text_color(text_color);

        el = match self.text_size {
            Some(size) => el.text_size(size),
            None => el.text_xs(),
        };

        if self.full_width {
            el = el.w_full();
        }
        if self.justify_between {
            el = el.justify_between();
        }
        if let Some(bg) = bg {
            el = el.bg(bg);
        }
        if let Some(border_color) = border {
            el = el.border_1().border_color(border_color);
        }

        if self.disabled {
            el = el.cursor_default().opacity(0.5);
        } else {
            el = el
                .cursor_pointer()
                .hover(move |s| s.bg(colors.hover_bg).text_color(hover_text));
            if let Some(handler) = self.on_click {
                el = el.on_click(move |event, window, cx| handler(event, window, cx));
            }
        }

        el.children(self.children)
    }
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

        let bubble = button_colors(ButtonVariant::Bubble, palette);
        assert_eq!(bubble.bg, None);
        assert_eq!(bubble.text, palette.bubble_ink);
        assert_eq!(bubble.hover_bg, palette.bubble_hover);
    }
}
