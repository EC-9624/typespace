use std::time::Duration;

use gpui::{
    Animation, AnimationExt, AnyElement, App, ElementId, InteractiveElement, IntoElement,
    MouseButton, MouseDownEvent, ParentElement, Pixels, RenderOnce, Styled, Window, div,
    ease_out_quint, px,
};

use crate::theme::ThemePalette;
use crate::theme_tokens::{MOTION_POP_IN_MS, RADIUS_XL};

type DismissHandler = Box<dyn Fn(&MouseDownEvent, &mut Window, &mut App) + 'static>;

/// Encapsulated full-window translucent scrim backdrop hosting a centered elevated dialog shell
/// (`RenderOnce` + `ParentElement`).
#[derive(IntoElement)]
pub struct ModalShell {
    backdrop_id: ElementId,
    card_id: ElementId,
    width: Pixels,
    top_offset: Pixels,
    palette: ThemePalette,
    on_dismiss: Option<DismissHandler>,
    children: Vec<AnyElement>,
}

/// Build an encapsulated modal dialog shell.
pub fn modal_shell(
    backdrop_id: impl Into<ElementId>,
    card_id: impl Into<ElementId>,
    width: Pixels,
    palette: ThemePalette,
) -> ModalShell {
    ModalShell::new(backdrop_id, card_id, width, palette)
}

impl ModalShell {
    pub fn new(
        backdrop_id: impl Into<ElementId>,
        card_id: impl Into<ElementId>,
        width: Pixels,
        palette: ThemePalette,
    ) -> Self {
        Self {
            backdrop_id: backdrop_id.into(),
            card_id: card_id.into(),
            width,
            top_offset: px(88.),
            palette,
            on_dismiss: None,
            children: Vec::new(),
        }
    }

    pub fn top_offset(mut self, offset: Pixels) -> Self {
        self.top_offset = offset;
        self
    }

    pub fn on_dismiss(
        mut self,
        handler: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.on_dismiss = Some(Box::new(handler));
        self
    }
}

impl ParentElement for ModalShell {
    fn extend(&mut self, elements: impl IntoIterator<Item = AnyElement>) {
        self.children.extend(elements);
    }
}

impl RenderOnce for ModalShell {
    fn render(self, _window: &mut Window, _cx: &mut App) -> impl IntoElement {
        let mut backdrop = div()
            .id(self.backdrop_id)
            .absolute()
            .inset_0()
            .bg(self.palette.scrim)
            .flex()
            .items_start()
            .justify_center()
            .pt(self.top_offset);

        if let Some(on_dismiss) = self.on_dismiss {
            backdrop = backdrop.on_mouse_down(MouseButton::Left, move |event, window, cx| {
                on_dismiss(event, window, cx);
            });
        }

        backdrop.child(
            div()
                .id(self.card_id)
                .w(self.width)
                .rounded(px(RADIUS_XL))
                .bg(self.palette.elevated)
                .border_1()
                .border_color(self.palette.border_strong)
                .shadow_xl()
                .flex()
                .flex_col()
                .overflow_hidden()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .children(self.children)
                .with_animation(
                    "modal-shell-enter",
                    Animation::new(Duration::from_millis(MOTION_POP_IN_MS))
                        .with_easing(ease_out_quint()),
                    |el, delta| el.opacity(delta).mt(px(-8. * (1.0 - delta))),
                ),
        )
    }
}
