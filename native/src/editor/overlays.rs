use std::ops::Range;
use std::time::Duration;

use gpui::{prelude::*, *};

use crate::editor::ProseEditor;
use crate::editor::blocks::{BlockKind, MarkKind};
use crate::editor::commands::SlashBlockOption;
use crate::icons::{Icon, icon};
use crate::text_input::TextInput;
use crate::theme::ThemePalette;

/// Anchor a floating overlay above `target` with a crisp GPUI fade-in animation.
pub fn float_above(
    anim_id: impl Into<SharedString>,
    target: Bounds<Pixels>,
    child: impl IntoElement,
) -> AnyElement {
    let animated = div().child(child).with_animation(
        anim_id.into(),
        Animation::new(Duration::from_millis(120)).with_easing(ease_out_quint()),
        |el, delta| el.opacity(delta).mt(px(4. * (1.0 - delta))),
    );
    deferred(
        anchored()
            .attach(target, Anchor::TopCenter)
            .anchor(Anchor::BottomCenter)
            .offset(point(px(0.), px(-8.)))
            .child(animated),
    )
    .with_priority(1)
    .into_any_element()
}

/// Anchor a floating overlay below `target` with a crisp GPUI fade-in animation.
pub fn float_below(
    anim_id: impl Into<SharedString>,
    target: Bounds<Pixels>,
    child: impl IntoElement,
) -> AnyElement {
    let animated = div().child(child).with_animation(
        anim_id.into(),
        Animation::new(Duration::from_millis(120)).with_easing(ease_out_quint()),
        |el, delta| el.opacity(delta).mt(px(-4. * (1.0 - delta))),
    );
    deferred(
        anchored()
            .attach(target, Anchor::BottomLeft)
            .anchor(Anchor::TopLeft)
            .offset(point(px(0.), px(6.)))
            .child(animated),
    )
    .with_priority(1)
    .into_any_element()
}

pub fn render_block_menu(
    block_index: usize,
    block_count: usize,
    block_kind: &BlockKind,
    palette: ThemePalette,
    cx: &mut Context<ProseEditor>,
) -> impl IntoElement {
    let is_textblock = block_kind.is_textblock();
    let can_move_up = block_index > 0;
    let can_move_down = block_index + 1 < block_count;

    let mut menu = div()
        .id("block-handle-menu")
        .w(px(212.))
        .p_1()
        .rounded_xl()
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border_strong)
        .shadow_lg()
        .flex()
        .flex_col()
        .gap_0p5()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

    if is_textblock {
        menu = menu.child(
            div()
                .px_2()
                .py_0p5()
                .text_size(px(10.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(palette.ink_muted)
                .child("TURN INTO"),
        );

        for &option in SlashBlockOption::TURN_INTO {
            let active = matches_block_kind(block_kind, option);
            let label = option.label();
            let color = if active { palette.ink } else { palette.ink_2 };
            menu = menu.child(
                div()
                    .id(SharedString::from(format!("bm-turn-{label}")))
                    .cursor_pointer()
                    .px_2()
                    .py_1()
                    .rounded_md()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .hover(move |s| s.bg(palette.subtle))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.convert_block(block_index, option, window, cx);
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .child(icon(slash_option_icon(option), px(13.), color))
                            .child(div().text_xs().text_color(color).child(label)),
                    )
                    .when(active, |el| el.child(icon(Icon::Check, px(12.), palette.accent))),
            );
        }

        menu = menu.child(div().my_1().h(px(1.)).bg(palette.border));
    }

    if can_move_up {
        menu = menu.child(block_menu_action(
            "bm-up",
            Icon::ArrowUp,
            "Move up",
            palette.ink,
            palette,
            cx.listener(move |this, _, _, cx| {
                this.move_block_to(block_index, block_index - 1, cx);
            }),
        ));
    }

    if can_move_down {
        menu = menu.child(block_menu_action(
            "bm-down",
            Icon::ArrowDown,
            "Move down",
            palette.ink,
            palette,
            cx.listener(move |this, _, _, cx| {
                this.move_block_to(block_index, block_index + 1, cx);
            }),
        ));
    }

    menu.child(block_menu_action(
        "bm-dup",
        Icon::Duplicate,
        "Duplicate",
        palette.ink,
        palette,
        cx.listener(move |this, _, _, cx| {
            this.duplicate_block(block_index, cx);
        }),
    ))
    .child(div().my_1().h(px(1.)).bg(palette.border))
    .child(block_menu_action(
        "bm-del",
        Icon::Trash,
        "Delete",
        palette.danger,
        palette,
        cx.listener(move |this, _, _, cx| {
            this.delete_block(block_index, cx);
        }),
    ))
}

fn block_menu_action(
    id: &'static str,
    leading: Icon,
    label: &'static str,
    color: Hsla,
    palette: ThemePalette,
    on_click: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    div()
        .id(id)
        .cursor_pointer()
        .px_2()
        .py_1()
        .rounded_md()
        .flex()
        .items_center()
        .gap_2()
        .hover(move |s| s.bg(palette.subtle))
        .on_click(on_click)
        .child(icon(leading, px(13.), color))
        .child(div().text_xs().text_color(color).child(label))
}

fn matches_block_kind(kind: &BlockKind, option: SlashBlockOption) -> bool {
    matches!(
        (kind, option),
        (BlockKind::Paragraph, SlashBlockOption::Paragraph)
            | (BlockKind::Heading { level: 1 }, SlashBlockOption::Heading1)
            | (BlockKind::Heading { level: 2 }, SlashBlockOption::Heading2)
            | (BlockKind::ChecklistItem { .. }, SlashBlockOption::Checklist)
            | (BlockKind::Callout, SlashBlockOption::Callout)
            | (BlockKind::Blockquote, SlashBlockOption::Quote)
            | (BlockKind::CodeBlock { .. }, SlashBlockOption::CodeBlock)
    )
}

pub fn render_selection_bubble(
    active_marks: &[MarkKind],
    palette: ThemePalette,
    cx: &mut Context<ProseEditor>,
) -> impl IntoElement {
    let mut row = div()
        .id("selection-bubble")
        .flex()
        .items_center()
        .gap_0p5()
        .px_1p5()
        .py_1()
        .rounded_lg()
        .bg(palette.bubble_bg)
        .border_1()
        .border_color(palette.bubble_border)
        .shadow_lg()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

    for &mark in MarkKind::FORMAT_BAR {
        let is_active = active_marks.contains(&mark);
        let btn = div()
            .id(SharedString::from(format!("bubble-{}", mark.as_str())))
            .cursor_pointer()
            .px_2()
            .py_0p5()
            .rounded_md()
            .text_xs()
            .font_weight(if mark == MarkKind::Bold || is_active {
                FontWeight::BOLD
            } else {
                FontWeight::MEDIUM
            })
            .text_color(if is_active {
                palette.accent
            } else {
                palette.bubble_ink
            })
            .when(is_active, |el| el.bg(palette.bubble_hover))
            .hover(move |s| s.bg(palette.bubble_hover))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.toggle_mark(mark, cx);
            }))
            .child(mark.short_label());
        row = row.child(btn);
    }

    let has_link = active_marks.contains(&MarkKind::Link);
    let link_color = if has_link {
        palette.accent
    } else {
        palette.bubble_ink
    };

    row.child(div().w(px(1.)).h(px(14.)).mx_1().bg(palette.bubble_border))
        .child(
            div()
                .id("bubble-link")
                .cursor_pointer()
                .px_1p5()
                .py_1()
                .rounded_md()
                .flex()
                .items_center()
                .gap_1()
                .text_xs()
                .font_weight(FontWeight::MEDIUM)
                .text_color(link_color)
                .hover(move |s| s.bg(palette.bubble_hover))
                .on_click(cx.listener(|this, _, window, cx| {
                    this.open_link_editor(window, cx);
                }))
                .child(icon(Icon::Link, px(13.), link_color)),
        )
}

pub fn render_link_editor(
    link_input: &Entity<TextInput>,
    palette: ThemePalette,
) -> impl IntoElement {
    div()
        .w(px(320.))
        .px_2p5()
        .py_1p5()
        .rounded_lg()
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.accent)
        .shadow_lg()
        .flex()
        .items_center()
        .gap_2()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(icon(Icon::Link, px(13.), palette.ink_muted))
        .child(div().flex_1().child(link_input.clone()))
}

pub fn render_slash_menu(
    options: &[SlashBlockOption],
    active_index: usize,
    slash_range: Range<usize>,
    palette: ThemePalette,
    cx: &mut Context<ProseEditor>,
) -> impl IntoElement {
    let mut menu = div()
        .id("slash-menu")
        .w(px(236.))
        .p_1()
        .rounded_xl()
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border_strong)
        .shadow_lg()
        .flex()
        .flex_col()
        .gap_0p5()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation());

    if options.is_empty() {
        return menu.child(
            div()
                .px_2p5()
                .py_2()
                .text_xs()
                .text_color(palette.ink_muted)
                .child("No matching blocks"),
        );
    }

    for (idx, option) in options.iter().copied().enumerate() {
        let selected = idx == active_index;
        let range = slash_range.clone();
        let icon_color = if selected {
            palette.ink
        } else {
            palette.ink_muted
        };
        menu = menu.child(
            div()
                .id(SharedString::from(format!("slash-opt-{idx}")))
                .cursor_pointer()
                .flex()
                .items_center()
                .justify_between()
                .px_2p5()
                .py_1p5()
                .rounded_lg()
                .when(selected, |el| el.bg(palette.subtle))
                .hover(move |s| s.bg(palette.subtle))
                .on_mouse_move(cx.listener(move |this, _, _, cx| {
                    this.set_slash_index(idx, cx);
                }))
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.pick_slash_option(range.clone(), option, window, cx);
                }))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon(slash_option_icon(option), px(14.), icon_color))
                        .child(
                            div()
                                .text_sm()
                                .font_weight(if selected {
                                    FontWeight::MEDIUM
                                } else {
                                    FontWeight::NORMAL
                                })
                                .text_color(if selected { palette.ink } else { palette.ink_2 })
                                .child(option.label()),
                        ),
                )
                .child(
                    div()
                        .text_xs()
                        .font_family(palette.mono_font())
                        .text_color(palette.ink_muted)
                        .child(option.shortcut()),
                ),
        );
    }

    menu
}

pub fn render_active_link_pill(
    href: &str,
    range: Range<usize>,
    palette: ThemePalette,
    cx: &mut Context<ProseEditor>,
) -> impl IntoElement {
    let display_url = if href.len() > 38 {
        format!("{}…", &href[..37])
    } else {
        href.to_owned()
    };
    let open_href = href.to_owned();

    div()
        .id("active-link-pill")
        .flex()
        .items_center()
        .gap_2()
        .px_2p5()
        .py_1()
        .rounded_lg()
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border_strong)
        .shadow_md()
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(
            div()
                .id("link-pill-open")
                .cursor_pointer()
                .flex()
                .items_center()
                .gap_1p5()
                .text_xs()
                .text_color(palette.accent)
                .hover(|s| s.underline())
                .on_click(move |_, _, cx| {
                    cx.open_url(&open_href);
                })
                .child(icon(Icon::ExternalLink, px(12.), palette.accent))
                .child(display_url),
        )
        .child(div().w(px(1.)).h(px(12.)).bg(palette.border))
        .child(
            div()
                .id("link-pill-unlink")
                .cursor_pointer()
                .flex()
                .items_center()
                .gap_1()
                .text_xs()
                .text_color(palette.ink_2)
                .hover(move |s| s.text_color(palette.danger))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.remove_link(range.clone(), cx);
                }))
                .child(icon(Icon::Unlink, px(12.), palette.ink_2))
                .child("Unlink"),
        )
}

const fn slash_option_icon(option: SlashBlockOption) -> Icon {
    match option {
        SlashBlockOption::Paragraph => Icon::Paragraph,
        SlashBlockOption::Heading1 => Icon::Heading1,
        SlashBlockOption::Heading2 => Icon::Heading2,
        SlashBlockOption::Checklist => Icon::Checklist,
        SlashBlockOption::Callout => Icon::Callout,
        SlashBlockOption::Quote => Icon::Blockquote,
        SlashBlockOption::CodeBlock => Icon::Code,
        SlashBlockOption::Divider => Icon::Divider,
        SlashBlockOption::Image => Icon::Image,
    }
}
