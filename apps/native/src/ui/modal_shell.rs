use std::time::Duration;

use gpui::{
    Animation, AnimationExt, App, Div, ElementId, InteractiveElement, IntoElement, MouseButton,
    MouseDownEvent, ParentElement, Pixels, Stateful, Styled, Window, div, ease_out_quint, px,
};

use crate::theme::ThemePalette;
use crate::theme_tokens::{MOTION_POP_IN_MS, RADIUS_XL};

/// Full-window translucent scrim backdrop hosting a centered elevated dialog shell.
pub fn modal_shell(
    backdrop_id: impl Into<ElementId>,
    card_id: impl Into<ElementId>,
    width: Pixels,
    palette: ThemePalette,
    on_dismiss: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static,
    content: impl IntoElement,
) -> Stateful<Div> {
    div()
        .id(backdrop_id)
        .absolute()
        .inset_0()
        .bg(palette.scrim)
        .flex()
        .items_start()
        .justify_center()
        .pt(px(88.))
        .on_mouse_down(MouseButton::Left, on_dismiss)
        .child(
            div()
                .id(card_id)
                .w(width)
                .rounded(px(RADIUS_XL))
                .bg(palette.elevated)
                .border_1()
                .border_color(palette.border_strong)
                .shadow_xl()
                .flex()
                .flex_col()
                .overflow_hidden()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .child(content)
                .with_animation(
                    "modal-shell-enter",
                    Animation::new(Duration::from_millis(MOTION_POP_IN_MS))
                        .with_easing(ease_out_quint()),
                    |el, delta| el.opacity(delta).mt(px(-8. * (1.0 - delta))),
                ),
        )
}
