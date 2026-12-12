use gpui::{
    AnyElement, App, ElementId, FontWeight, InteractiveElement, IntoElement, MouseButton,
    ParentElement, Pixels, RenderOnce, Styled, Window, div, px,
};

use crate::theme::ThemePalette;
use crate::theme_tokens::RADIUS_PILL;

/// Encapsulated dark transient floating overlay surface (`RenderOnce` + `ParentElement`)
/// used for the selection bubble, image action pill, undo toast, size pill, and tooltips.
#[derive(IntoElement)]
pub struct FloatingPill {
    id: Option<ElementId>,
    palette: ThemePalette,
    px: Option<Pixels>,
    py: Option<Pixels>,
    gap: Option<Pixels>,
    rounded: Pixels,
    shadow_lg: bool,
    text_size: Option<Pixels>,
    font_weight: Option<FontWeight>,
    stop_propagation: bool,
    children: Vec<AnyElement>,
}

/// Build an encapsulated dark floating pill container.
pub fn floating_pill(palette: ThemePalette) -> FloatingPill {
    FloatingPill::new(palette)
}

impl FloatingPill {
    pub fn new(palette: ThemePalette) -> Self {
        Self {
            id: None,
            palette,
            px: None,
            py: None,
            gap: None,
            rounded: px(RADIUS_PILL),
            shadow_lg: false,
            text_size: None,
            font_weight: None,
            stop_propagation: false,
            children: Vec::new(),
        }
    }

    pub fn id(mut self, id: impl Into<ElementId>) -> Self {
        self.id = Some(id.into());
        self
    }

    pub fn px(mut self, value: Pixels) -> Self {
        self.px = Some(value);
        self
    }

    pub fn py(mut self, value: Pixels) -> Self {
        self.py = Some(value);
        self
    }

    pub fn gap(mut self, value: Pixels) -> Self {
        self.gap = Some(value);
        self
    }

    pub fn rounded(mut self, value: Pixels) -> Self {
        self.rounded = value;
        self
    }

    pub fn shadow_lg(mut self) -> Self {
        self.shadow_lg = true;
        self
    }

    pub fn text_size(mut self, size: Pixels) -> Self {
        self.text_size = Some(size);
        self
    }

    pub fn font_weight(mut self, weight: FontWeight) -> Self {
        self.font_weight = Some(weight);
        self
    }

    pub fn stop_propagation(mut self) -> Self {
        self.stop_propagation = true;
        self
    }
}

impl ParentElement for FloatingPill {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements);
    }
}

impl RenderOnce for FloatingPill {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let mut el = div()
            .flex()
            .items_center()
            .rounded(self.rounded)
            .bg(self.palette.bubble_bg)
            .border_1()
            .border_color(self.palette.bubble_border)
            .text_color(self.palette.bubble_ink);

        if self.shadow_lg {
            el = el.shadow_lg();
        } else {
            el = el.shadow_md();
        }
        if let Some(px_val) = self.px {
            el = el.px(px_val);
        }
        if let Some(py_val) = self.py {
            el = el.py(py_val);
        }
        if let Some(gap_val) = self.gap {
            el = el.gap(gap_val);
        }
        if let Some(size) = self.text_size {
            el = el.text_size(size);
        }
        if let Some(weight) = self.font_weight {
            el = el.font_weight(weight);
        }
        if self.stop_propagation {
            el = el.on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        }

        if let Some(id) = self.id {
            el.id(id).children(self.children).into_any_element()
        } else {
            el.children(self.children).into_any_element()
        }
    }
}

/// Hairline vertical divider for separating groups inside a dark floating pill.
#[derive(IntoElement)]
pub struct FloatingPillDivider {
    palette: ThemePalette,
}

pub fn floating_pill_divider(palette: ThemePalette) -> FloatingPillDivider {
    FloatingPillDivider { palette }
}

impl RenderOnce for FloatingPillDivider {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        div()
            .w(px(1.))
            .h(px(14.))
            .mx_1()
            .bg(self.palette.bubble_border)
    }
}
