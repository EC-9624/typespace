use gpui::{
    AnyElement, App, ClickEvent, ElementId, FontWeight, Hsla, InteractiveElement, IntoElement,
    MouseButton, MouseMoveEvent, ParentElement, Pixels, RenderOnce, SharedString,
    StatefulInteractiveElement, Styled, Window, div, prelude::FluentBuilder, px,
};

use crate::icons::{Icon, icon};
use crate::theme::ThemePalette;
use crate::theme_tokens::{RADIUS_SM, RADIUS_XL};

type ClickHandler = Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;
type MouseMoveHandler = Box<dyn Fn(&MouseMoveEvent, &mut Window, &mut App) + 'static>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MenuRowTone {
    Default,
    Secondary,
    Danger,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MenuRowColors {
    pub icon: Hsla,
    pub label: Hsla,
    pub active_bg: Option<Hsla>,
    pub hover_bg: Hsla,
}

pub fn menu_row_colors(tone: MenuRowTone, active: bool, palette: ThemePalette) -> MenuRowColors {
    let (icon_color, label_color) = match tone {
        MenuRowTone::Default => (palette.ink, palette.ink),
        MenuRowTone::Secondary if active => (palette.ink, palette.ink),
        MenuRowTone::Secondary => (palette.ink_muted, palette.ink_2),
        MenuRowTone::Danger => (palette.danger, palette.danger),
    };

    MenuRowColors {
        icon: icon_color,
        label: label_color,
        active_bg: active.then_some(palette.subtle),
        hover_bg: palette.subtle,
    }
}

/// Elevated 1px-bordered popover surface (`RenderOnce` + `ParentElement`) that stops left mouse-down propagation.
#[derive(IntoElement)]
pub struct Popover {
    id: ElementId,
    palette: ThemePalette,
    width: Option<Pixels>,
    mx: Option<Pixels>,
    mt: Option<Pixels>,
    mb: Option<Pixels>,
    stop_propagation: bool,
    children: Vec<AnyElement>,
}

/// Build an elevated popover surface.
pub fn popover(id: impl Into<ElementId>, palette: ThemePalette) -> Popover {
    Popover::new(id, palette)
}

impl Popover {
    pub fn new(id: impl Into<ElementId>, palette: ThemePalette) -> Self {
        Self {
            id: id.into(),
            palette,
            width: None,
            mx: None,
            mt: None,
            mb: None,
            stop_propagation: true,
            children: Vec::new(),
        }
    }

    pub fn w(mut self, width: Pixels) -> Self {
        self.width = Some(width);
        self
    }

    pub fn mx(mut self, value: Pixels) -> Self {
        self.mx = Some(value);
        self
    }

    pub fn mt(mut self, value: Pixels) -> Self {
        self.mt = Some(value);
        self
    }

    pub fn mb(mut self, value: Pixels) -> Self {
        self.mb = Some(value);
        self
    }

    pub fn stop_propagation(mut self, stop: bool) -> Self {
        self.stop_propagation = stop;
        self
    }
}

impl ParentElement for Popover {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements);
    }
}

impl RenderOnce for Popover {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let mut el = div()
            .id(self.id)
            .p_1()
            .rounded(px(RADIUS_XL))
            .bg(self.palette.elevated)
            .border_1()
            .border_color(self.palette.border)
            .shadow_lg()
            .flex()
            .flex_col()
            .gap_0p5();

        if let Some(width) = self.width {
            el = el.w(width);
        }
        if let Some(mx) = self.mx {
            el = el.mx(mx);
        }
        if let Some(mt) = self.mt {
            el = el.mt(mt);
        }
        if let Some(mb) = self.mb {
            el = el.mb(mb);
        }
        if self.stop_propagation {
            el = el.on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());
        }

        el.children(self.children)
    }
}

/// Small uppercase section label inside a popover menu.
#[derive(IntoElement)]
pub struct MenuSectionLabel {
    label: SharedString,
    palette: ThemePalette,
}

pub fn menu_section_label(
    label: impl Into<SharedString>,
    palette: ThemePalette,
) -> MenuSectionLabel {
    MenuSectionLabel {
        label: label.into(),
        palette,
    }
}

impl RenderOnce for MenuSectionLabel {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        div()
            .px_2()
            .py_0p5()
            .text_size(px(10.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(self.palette.ink_muted)
            .child(self.label)
    }
}

/// Hairline horizontal divider inside a popover menu.
#[derive(IntoElement)]
pub struct MenuDivider {
    palette: ThemePalette,
}

pub fn menu_divider(palette: ThemePalette) -> MenuDivider {
    MenuDivider { palette }
}

impl RenderOnce for MenuDivider {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        div().my_1().h(px(1.)).bg(self.palette.border)
    }
}

/// Encapsulated popover menu row (`RenderOnce`).
#[derive(IntoElement)]
pub struct MenuRow {
    id: ElementId,
    label: SharedString,
    palette: ThemePalette,
    leading: Option<Icon>,
    icon_size: Pixels,
    tone: MenuRowTone,
    active: bool,
    checked: bool,
    disabled: bool,
    shortcut: Option<SharedString>,
    px: Pixels,
    py: Pixels,
    rounded: Pixels,
    on_mouse_move: Option<MouseMoveHandler>,
    on_click: Option<ClickHandler>,
}

/// Build an encapsulated popover menu row.
pub fn menu_row(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    palette: ThemePalette,
) -> MenuRow {
    MenuRow::new(id, label, palette)
}

impl MenuRow {
    pub fn new(
        id: impl Into<ElementId>,
        label: impl Into<SharedString>,
        palette: ThemePalette,
    ) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            palette,
            leading: None,
            icon_size: px(13.),
            tone: MenuRowTone::Default,
            active: false,
            checked: false,
            disabled: false,
            shortcut: None,
            px: px(8.),
            py: px(4.),
            rounded: px(RADIUS_SM),
            on_mouse_move: None,
            on_click: None,
        }
    }

    pub fn icon(mut self, kind: Icon) -> Self {
        self.leading = Some(kind);
        self
    }

    pub fn icon_size(mut self, size: Pixels) -> Self {
        self.icon_size = size;
        self
    }

    pub fn tone(mut self, tone: MenuRowTone) -> Self {
        self.tone = tone;
        self
    }

    pub fn active(mut self, active: bool) -> Self {
        self.active = active;
        self
    }

    pub fn checked(mut self, checked: bool) -> Self {
        self.checked = checked;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.disabled = disabled;
        self
    }

    pub fn shortcut(mut self, shortcut: impl Into<SharedString>) -> Self {
        self.shortcut = Some(shortcut.into());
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

    pub fn rounded(mut self, value: Pixels) -> Self {
        self.rounded = value;
        self
    }

    pub fn on_mouse_move(
        mut self,
        handler: impl Fn(&MouseMoveEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_mouse_move = Some(Box::new(handler));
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

impl RenderOnce for MenuRow {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let palette = self.palette;
        let colors = menu_row_colors(self.tone, self.active, palette);
        let mut row = div()
            .id(self.id)
            .px(self.px)
            .py(self.py)
            .rounded(self.rounded)
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .min_w_0()
                    .when_some(self.leading, |el, kind| {
                        el.child(icon(kind, self.icon_size, colors.icon))
                    })
                    .child(
                        div()
                            .text_xs()
                            .when(self.active, |el| el.font_weight(FontWeight::MEDIUM))
                            .text_color(colors.label)
                            .truncate()
                            .child(self.label),
                    ),
            )
            .when_some(self.shortcut, |el, badge| {
                el.child(
                    div()
                        .text_xs()
                        .font_family(palette.mono_font())
                        .text_color(palette.ink_muted)
                        .child(badge),
                )
            })
            .when(self.checked, |el| {
                el.child(icon(Icon::Check, px(12.), palette.accent))
            });

        if let Some(active_bg) = colors.active_bg {
            row = row.bg(active_bg);
        }

        if self.disabled {
            row = row.cursor_default().opacity(0.5);
        } else {
            row = row.cursor_pointer().hover(move |s| s.bg(colors.hover_bg));
            if let Some(handler) = self.on_mouse_move {
                row = row.on_mouse_move(move |event, window, cx| handler(event, window, cx));
            }
            if let Some(handler) = self.on_click {
                row = row.on_click(move |event, window, cx| handler(event, window, cx));
            }
        }

        row
    }
}

#[cfg(test)]
mod tests {
    use super::{MenuRowTone, menu_row_colors};
    use crate::theme::ThemePalette;

    #[test]
    fn menu_row_colors_distinguish_default_secondary_active_and_danger() {
        let palette = ThemePalette::dark();

        let default = menu_row_colors(MenuRowTone::Default, false, palette);
        assert_eq!(default.icon, palette.ink);
        assert_eq!(default.label, palette.ink);
        assert_eq!(default.active_bg, None);

        let secondary_idle = menu_row_colors(MenuRowTone::Secondary, false, palette);
        assert_eq!(secondary_idle.icon, palette.ink_muted);
        assert_eq!(secondary_idle.label, palette.ink_2);
        assert_eq!(secondary_idle.active_bg, None);

        let secondary_active = menu_row_colors(MenuRowTone::Secondary, true, palette);
        assert_eq!(secondary_active.icon, palette.ink);
        assert_eq!(secondary_active.label, palette.ink);
        assert_eq!(secondary_active.active_bg, Some(palette.subtle));

        let danger = menu_row_colors(MenuRowTone::Danger, false, palette);
        assert_eq!(danger.icon, palette.danger);
        assert_eq!(danger.label, palette.danger);
    }
}
