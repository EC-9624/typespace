use gpui::{
    App, AppContext, ClickEvent, Context, ElementId, Hsla, InteractiveElement, IntoElement,
    MouseButton, ParentElement, Pixels, Render, RenderOnce, SharedString,
    StatefulInteractiveElement, Styled, Window, div, px,
};

use crate::floating_pill::floating_pill;
use crate::icons::{Icon, icon};
use crate::theme::ThemePalette;
use crate::theme_tokens::{ICON_SIZE, RADIUS_PILL, RADIUS_SM};

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconButtonSurface {
    Ghost,
    Bubble,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IconButtonColors {
    pub icon: Hsla,
    pub active_bg: Option<Hsla>,
    pub hover_bg: Hsla,
}

pub fn icon_button_colors(
    surface: IconButtonSurface,
    active: bool,
    muted: bool,
    palette: ThemePalette,
) -> IconButtonColors {
    match surface {
        IconButtonSurface::Ghost => IconButtonColors {
            icon: if active {
                palette.ink
            } else if muted {
                palette.ink_muted
            } else {
                palette.ink_2
            },
            active_bg: active.then_some(palette.subtle_hover),
            hover_bg: palette.subtle_hover,
        },
        IconButtonSurface::Bubble => IconButtonColors {
            icon: if active {
                palette.accent
            } else {
                palette.bubble_ink
            },
            active_bg: active.then_some(palette.bubble_hover),
            hover_bg: palette.bubble_hover,
        },
    }
}

/// Encapsulated quiet icon trigger button (`RenderOnce`).
#[derive(IntoElement)]
pub struct IconButton {
    id: ElementId,
    kind: Icon,
    palette: ThemePalette,
    size: Pixels,
    icon_size: Pixels,
    surface: IconButtonSurface,
    active: bool,
    muted: bool,
    pill: bool,
    disabled: bool,
    stop_propagation: bool,
    hover_bg: Option<Hsla>,
    tooltip: Option<SharedString>,
    on_click: Option<ClickHandler>,
}

/// Build an encapsulated quiet icon trigger button.
pub fn icon_button(id: impl Into<ElementId>, kind: Icon, palette: ThemePalette) -> IconButton {
    IconButton::new(id, kind, palette)
}

impl IconButton {
    pub fn new(id: impl Into<ElementId>, kind: Icon, palette: ThemePalette) -> Self {
        Self {
            id: id.into(),
            kind,
            palette,
            size: px(26.),
            icon_size: px(ICON_SIZE),
            surface: IconButtonSurface::Ghost,
            active: false,
            muted: false,
            pill: false,
            disabled: false,
            stop_propagation: false,
            hover_bg: None,
            tooltip: None,
            on_click: None,
        }
    }

    pub fn size(mut self, size: Pixels) -> Self {
        self.size = size;
        self
    }

    pub fn icon_size(mut self, size: Pixels) -> Self {
        self.icon_size = size;
        self
    }

    pub fn surface(mut self, surface: IconButtonSurface) -> Self {
        self.surface = surface;
        self
    }

    pub fn active(mut self, active: bool) -> Self {
        self.active = active;
        self
    }

    pub fn muted(mut self, muted: bool) -> Self {
        self.muted = muted;
        self
    }

    pub fn pill(mut self) -> Self {
        self.pill = true;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn stop_propagation(mut self) -> Self {
        self.stop_propagation = true;
        self
    }

    pub fn hover_bg(mut self, color: Hsla) -> Self {
        self.hover_bg = Some(color);
        self
    }

    pub fn tooltip(mut self, label: impl Into<SharedString>) -> Self {
        self.tooltip = Some(label.into());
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

impl RenderOnce for IconButton {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let colors = icon_button_colors(self.surface, self.active, self.muted, self.palette);
        let hover_bg = self.hover_bg.unwrap_or(colors.hover_bg);
        let radius = if self.pill {
            px(RADIUS_PILL)
        } else {
            px(RADIUS_SM)
        };

        let mut el = div()
            .id(self.id)
            .flex_shrink_0()
            .w(self.size)
            .h(self.size)
            .rounded(radius)
            .flex()
            .items_center()
            .justify_center()
            .child(icon(self.kind, self.icon_size, colors.icon));

        if let Some(active_bg) = colors.active_bg {
            el = el.bg(active_bg);
        }

        if self.stop_propagation {
            el = el.on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        }

        if self.disabled {
            el = el.cursor_default().opacity(0.5);
        } else {
            el = el.cursor_pointer().hover(move |s| s.bg(hover_bg));
            if let Some(handler) = self.on_click {
                el = el.on_click(move |event, window, cx| handler(event, window, cx));
            }
        }

        if let Some(tip) = self.tooltip {
            let palette = self.palette;
            el = el.tooltip(move |_window, cx| {
                let label = tip.clone();
                cx.new(move |_| TooltipView { label, palette }).into()
            });
        }

        el
    }
}

struct TooltipView {
    label: SharedString,
    palette: ThemePalette,
}

impl Render for TooltipView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        floating_pill(self.palette)
            .px(px(8.))
            .py(px(2.))
            .rounded(px(RADIUS_SM))
            .text_size(px(12.))
            .child(self.label.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::{IconButtonSurface, icon_button_colors};
    use crate::theme::ThemePalette;

    #[test]
    fn ghost_icon_button_colors_reflect_muted_and_active_states() {
        let palette = ThemePalette::light();

        let normal = icon_button_colors(IconButtonSurface::Ghost, false, false, palette);
        assert_eq!(normal.icon, palette.ink_2);
        assert_eq!(normal.active_bg, None);
        assert_eq!(normal.hover_bg, palette.subtle_hover);

        let muted = icon_button_colors(IconButtonSurface::Ghost, false, true, palette);
        assert_eq!(muted.icon, palette.ink_muted);
        assert_eq!(muted.active_bg, None);

        let active = icon_button_colors(IconButtonSurface::Ghost, true, true, palette);
        assert_eq!(active.icon, palette.ink);
        assert_eq!(active.active_bg, Some(palette.subtle_hover));
    }

    #[test]
    fn bubble_icon_button_colors_use_bubble_tokens_and_accent_active_tint() {
        let palette = ThemePalette::dark();

        let idle = icon_button_colors(IconButtonSurface::Bubble, false, false, palette);
        assert_eq!(idle.icon, palette.bubble_ink);
        assert_eq!(idle.active_bg, None);
        assert_eq!(idle.hover_bg, palette.bubble_hover);

        let active = icon_button_colors(IconButtonSurface::Bubble, true, false, palette);
        assert_eq!(active.icon, palette.accent);
        assert_eq!(active.active_bg, Some(palette.bubble_hover));
    }
}
