use gpui::{
    Div, ElementId, FontWeight, Hsla, InteractiveElement, MouseButton, ParentElement, Pixels,
    SharedString, Stateful, Styled, div, prelude::FluentBuilder, px,
};

use crate::icons::{Icon, icon};
use crate::theme::ThemePalette;
use crate::theme_tokens::{RADIUS_SM, RADIUS_XL};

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

/// Elevated 1px-bordered popover surface that stops left mouse-down propagation.
pub fn popover_surface(id: impl Into<ElementId>, palette: ThemePalette) -> Stateful<Div> {
    div()
        .id(id)
        .p_1()
        .rounded(px(RADIUS_XL))
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border)
        .shadow_lg()
        .flex()
        .flex_col()
        .gap_0p5()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
}

/// Small uppercase section label inside a popover menu.
pub fn menu_section_label(label: impl Into<SharedString>, palette: ThemePalette) -> Div {
    div()
        .px_2()
        .py_0p5()
        .text_size(px(10.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(palette.ink_muted)
        .child(label.into())
}

/// Hairline horizontal divider inside a popover menu.
pub fn menu_divider(palette: ThemePalette) -> Div {
    div().my_1().h(px(1.)).bg(palette.border)
}

pub struct MenuRow {
    id: ElementId,
    label: SharedString,
    palette: ThemePalette,
    leading: Option<Icon>,
    icon_size: Pixels,
    tone: MenuRowTone,
    active: bool,
    checked: bool,
    shortcut: Option<SharedString>,
}

/// Start building a uniform popover menu row. Call `.build()` to obtain a composable `Stateful<Div>`.
///
/// Hover styling is configured internally by `.build()`; do not chain `.hover(...)` on the returned element.
pub fn menu_row(
    id: impl Into<ElementId>,
    label: impl Into<SharedString>,
    palette: ThemePalette,
) -> MenuRow {
    MenuRow {
        id: id.into(),
        label: label.into(),
        palette,
        leading: None,
        icon_size: px(13.),
        tone: MenuRowTone::Default,
        active: false,
        checked: false,
        shortcut: None,
    }
}

impl MenuRow {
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

    pub fn shortcut(mut self, shortcut: impl Into<SharedString>) -> Self {
        self.shortcut = Some(shortcut.into());
        self
    }

    pub fn build(self) -> Stateful<Div> {
        let palette = self.palette;
        let colors = menu_row_colors(self.tone, self.active, palette);
        let mut row = div()
            .id(self.id)
            .cursor_pointer()
            .px_2()
            .py_1()
            .rounded(px(RADIUS_SM))
            .flex()
            .items_center()
            .justify_between()
            .gap_2()
            .hover(move |s| s.bg(colors.hover_bg))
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
