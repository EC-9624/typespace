use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use gpui::{prelude::*, *};

use crate::editor::blocks::{BlockKind, BlockRow};
use crate::editor::image_view::{ImageBlockProps, render_image_block};
use crate::editor::media::ImageResizeState;
use crate::editor::{BlockLayoutEntry, InlineInput, LayoutCache, ProseEditor, RowBoundsCache};
use crate::icons::{Icon, icon};
use crate::theme::ThemePalette;

/// Payload carried by GPUI drag-and-drop when reordering a block via its `⋮⋮` handle.
#[derive(Clone, Debug)]
pub struct DraggedBlock {
    pub index: usize,
    pub label: &'static str,
}

struct DragGhost {
    label: &'static str,
    palette: ThemePalette,
}

impl Render for DragGhost {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .px_2p5()
            .py_1()
            .rounded_lg()
            .bg(self.palette.elevated)
            .border_1()
            .border_color(self.palette.accent)
            .shadow_md()
            .flex()
            .items_center()
            .gap_1p5()
            .text_xs()
            .font_weight(FontWeight::MEDIUM)
            .text_color(self.palette.ink)
            .child(icon(Icon::Grip, px(12.), self.palette.accent))
            .child(self.label)
    }
}

pub struct GutterRenderProps {
    pub row_index: usize,
    pub block_label: &'static str,
    pub menu_open: bool,
    pub from_y: Pixels,
    pub to_y: Pixels,
    pub anim_seq: u64,
    pub grip_bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
    pub palette: ThemePalette,
}

pub struct BlockRenderCtx<'a> {
    pub sel_range: Range<usize>,
    pub caret_pos: Option<usize>,
    pub show_empty_placeholder: bool,
    pub prose_width: Pixels,
    pub layouts: LayoutCache,
    pub row_bounds: RowBoundsCache,
    pub active_resize: Option<&'a ImageResizeState>,
    pub inline_input: Option<&'a InlineInput>,
    pub media_resolved: &'a HashMap<String, PathBuf>,
    pub media_in_flight: &'a HashSet<String>,
    pub media_failed: &'a HashSet<String>,
    pub palette: ThemePalette,
}

/// Vertical alignment offset from the top of a block slot to center the `+ ⋮⋮` gutter
/// with the block's first line of text or visual chrome.
pub fn gutter_top_offset(kind: &BlockKind) -> Pixels {
    match kind {
        BlockKind::Heading { level: 1 } => px(24.),
        BlockKind::Heading { .. } => px(17.),
        BlockKind::Blockquote | BlockKind::Callout | BlockKind::CodeBlock { .. } => px(13.),
        BlockKind::HorizontalRule => px(2.),
        BlockKind::ImageBlock { src, .. } if src.is_empty() => px(15.),
        BlockKind::ImageBlock { .. } => px(16.),
        _ => px(6.),
    }
}

/// Render the single gliding Block Gutter (`+` insert & `⋮⋮` handle/drag) positioned via
/// GPUI `with_animation` so it glides smoothly at 120 FPS whenever cursor or hover changes block.
pub fn render_gliding_gutter(
    props: GutterRenderProps,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    let palette = props.palette;
    let row_index = props.row_index;
    let block_label = props.block_label;
    let grip_bounds = props.grip_bounds;
    let from_y = props.from_y;
    let to_y = props.to_y;

    div()
        .id("gliding-block-gutter")
        .absolute()
        .left_0()
        .w(px(44.))
        .pr_1p5()
        .flex()
        .items_center()
        .justify_end()
        .gap_0p5()
        .child(
            div()
                .id("gutter-add-btn")
                .cursor_pointer()
                .w(px(18.))
                .h(px(20.))
                .rounded_md()
                .flex()
                .items_center()
                .justify_center()
                .hover(move |s| s.bg(palette.subtle_hover))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.insert_slash_below(row_index, window, cx);
                }))
                .child(icon(Icon::Plus, px(12.), palette.ink_muted)),
        )
        .child(
            div()
                .id("gutter-grip-btn")
                .relative()
                .cursor_grab()
                .w(px(18.))
                .h(px(20.))
                .rounded_md()
                .flex()
                .items_center()
                .justify_center()
                .when(props.menu_open, |el| el.bg(palette.subtle_hover))
                .hover(move |s| s.bg(palette.subtle_hover))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.toggle_block_menu(row_index, cx);
                }))
                .on_drag(
                    DraggedBlock {
                        index: row_index,
                        label: block_label,
                    },
                    move |drag, _, _, cx| {
                        let label = drag.label;
                        cx.new(|_| DragGhost { label, palette })
                    },
                )
                .child(icon(
                    Icon::Grip,
                    px(12.),
                    if props.menu_open {
                        palette.ink
                    } else {
                        palette.ink_muted
                    },
                ))
                .child(
                    canvas(
                        |_, _, _| (),
                        move |bounds, _, _, _| {
                            grip_bounds.set(Some(bounds));
                        },
                    )
                    .absolute()
                    .inset_0(),
                ),
        )
        .with_animation(
            SharedString::from(format!("gutter-glide-{}", props.anim_seq)),
            Animation::new(Duration::from_millis(140)).with_easing(ease_out_quint()),
            move |el, delta| el.top(from_y + (to_y - from_y) * delta),
        )
        .into_any_element()
}

/// Render a single top-level block row with its 44px left gutter rail, hover tracking,
/// drag-and-drop reorder drop target, and GPUI block presentation.
pub fn render_block(
    row: &BlockRow,
    ctx: &BlockRenderCtx<'_>,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    let row_index = row.index;
    let palette = ctx.palette;
    let row_bounds = Rc::clone(&ctx.row_bounds);

    let inner = match &row.kind {
        BlockKind::HorizontalRule => div()
            .id(SharedString::from(format!("block-hr-{row_index}")))
            .w_full()
            .py_3()
            .child(div().w_full().h(px(1.)).bg(palette.border))
            .into_any_element(),

        BlockKind::ImageBlock {
            src,
            caption,
            width_pct,
        } => {
            let url_input = match ctx.inline_input {
                Some(InlineInput::ImageUrl {
                    node_pos, input, ..
                }) if *node_pos == row.node_pos => Some(input),
                _ => None,
            };
            let caption_input = match ctx.inline_input {
                Some(InlineInput::ImageCaption {
                    node_pos, input, ..
                }) if *node_pos == row.node_pos => Some(input),
                _ => None,
            };
            render_image_block(
                ImageBlockProps {
                    row_index,
                    node_pos: row.node_pos,
                    src,
                    caption,
                    width_pct: *width_pct,
                    prose_width: ctx.prose_width,
                    live_resize: ctx.active_resize.filter(|r| r.node_pos == row.node_pos),
                    url_input,
                    caption_input,
                    cached_path: ctx.media_resolved.get(src.as_ref()),
                    is_loading: ctx.media_in_flight.contains(src.as_ref()),
                    load_failed: ctx.media_failed.contains(src.as_ref()),
                    palette,
                },
                cx,
            )
        }

        _ => {
            let text_body = render_text_body(row, ctx);
            wrap_textblock_chrome(row, text_body, palette, cx)
        }
    };

    div()
        .id(SharedString::from(format!("block-slot-{row_index}")))
        .relative()
        .w_full()
        .pl(px(44.))
        .border_t_2()
        .border_color(gpui::transparent_black())
        .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
            this.set_hovered_block(row_index, *hovered, cx);
        }))
        .drag_over::<DraggedBlock>(move |style, drag, _, _| {
            if drag.index == row_index {
                style
            } else {
                style.border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedBlock, _, cx| {
            this.move_block_to(drag.index, row_index, cx);
        }))
        .child(
            canvas(
                |_, _, _| (),
                move |bounds, _, _, _| {
                    row_bounds.borrow_mut().insert(row_index, bounds);
                },
            )
            .absolute()
            .inset_0(),
        )
        .child(inner)
        .into_any_element()
}

fn render_text_body(row: &BlockRow, ctx: &BlockRenderCtx<'_>) -> Div {
    let palette = ctx.palette;
    let is_empty = row.text.is_empty();
    let display_text: SharedString = if is_empty {
        if ctx.show_empty_placeholder {
            "Write, or type '/' for blocks…".into()
        } else {
            " ".into()
        }
    } else {
        row.text.clone()
    };

    let mut highlights = if is_empty {
        if ctx.show_empty_placeholder {
            vec![(
                0..display_text.len(),
                HighlightStyle {
                    color: Some(palette.ink_muted),
                    ..Default::default()
                },
            )]
        } else {
            Vec::new()
        }
    } else {
        row.highlights.clone()
    };

    if !is_empty
        && ctx.sel_range.start < ctx.sel_range.end
        && ctx.sel_range.end > row.content_start
        && ctx.sel_range.start < row.content_end
    {
        let a_byte = row.byte_for_doc_pos(ctx.sel_range.start.max(row.content_start));
        let b_byte = row.byte_for_doc_pos(ctx.sel_range.end.min(row.content_end));
        if a_byte < b_byte {
            highlights.push((
                a_byte..b_byte,
                HighlightStyle {
                    background_color: Some(palette.selection),
                    ..Default::default()
                },
            ));
        }
    }

    let mut styled = StyledText::new(display_text);
    if !highlights.is_empty() {
        styled = styled.with_highlights(highlights);
    }
    if !is_empty && !row.mono_ranges.is_empty() {
        styled = styled.with_font_family_overrides(row.mono_ranges.clone());
    }

    let text_layout = styled.layout().clone();
    let row_index = row.index;
    let layouts = Rc::clone(&ctx.layouts);
    let row_caret_byte = ctx
        .caret_pos
        .filter(|&pos| row.contains_doc_pos(pos))
        .map(|pos| if is_empty { 0 } else { row.byte_for_doc_pos(pos) });

    div()
        .relative()
        .w_full()
        .child(styled)
        .child(
            canvas(
                |_, _, _| (),
                move |bounds, _, window, _cx| {
                    layouts.borrow_mut().insert(
                        row_index,
                        BlockLayoutEntry {
                            layout: text_layout.clone(),
                            bounds,
                        },
                    );
                    if let Some(caret_byte) = row_caret_byte {
                        let lh = text_layout.line_height().max(px(18.));
                        let pt = if is_empty {
                            bounds.origin
                        } else {
                            text_layout
                                .position_for_index(caret_byte)
                                .unwrap_or(bounds.origin)
                        };
                        window.paint_quad(fill(
                            Bounds::new(
                                point(pt.x, pt.y + px(1.)),
                                size(px(2.), (lh - px(2.)).max(px(14.))),
                            ),
                            palette.accent,
                        ));
                    }
                },
            )
            .absolute()
            .inset_0(),
        )
}

fn wrap_textblock_chrome(
    row: &BlockRow,
    text_body: impl IntoElement,
    palette: ThemePalette,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    match &row.kind {
        BlockKind::Heading { level } => {
            let is_h1 = *level <= 1;
            div()
                .w_full()
                .pt(if is_h1 { px(18.) } else { px(14.) })
                .pb(px(4.))
                .text_size(if is_h1 { px(24.) } else { px(19.) })
                .line_height(if is_h1 { px(32.) } else { px(26.) })
                .font_weight(FontWeight::BOLD)
                .text_color(palette.ink)
                .child(text_body)
                .into_any_element()
        }
        BlockKind::Blockquote => div()
            .w_full()
            .my_2()
            .pl_4()
            .py_1()
            .border_l_2()
            .border_color(palette.accent)
            .text_size(px(15.5))
            .line_height(px(25.))
            .italic()
            .text_color(palette.ink_2)
            .child(text_body)
            .into_any_element(),
        BlockKind::Callout => div()
            .w_full()
            .my_2()
            .px_4()
            .py_3()
            .rounded_xl()
            .bg(palette.subtle)
            .border_1()
            .border_color(palette.border)
            .text_size(px(14.5))
            .line_height(px(23.))
            .text_color(palette.ink)
            .child(text_body)
            .into_any_element(),
        BlockKind::ChecklistItem { checked } => {
            let node_pos = row.node_pos;
            let is_checked = *checked;
            div()
                .w_full()
                .py(px(3.))
                .flex()
                .items_start()
                .gap_2p5()
                .child(
                    div()
                        .id(SharedString::from(format!("check-box-{}", row.index)))
                        .mt(px(4.))
                        .w(px(16.))
                        .h(px(16.))
                        .flex_shrink_0()
                        .rounded(px(4.))
                        .border_1()
                        .border_color(if is_checked {
                            palette.accent
                        } else {
                            palette.border_strong
                        })
                        .bg(if is_checked {
                            palette.accent
                        } else {
                            gpui::transparent_black()
                        })
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .justify_center()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.toggle_checklist(node_pos, cx);
                        }))
                        .when(is_checked, |el| el.child(icon(Icon::Check, px(11.), palette.elevated))),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_size(px(15.5))
                        .line_height(px(25.))
                        .text_color(if is_checked {
                            palette.ink_muted
                        } else {
                            palette.ink
                        })
                        .child(text_body),
                )
                .into_any_element()
        }
        BlockKind::CodeBlock { language } => div()
            .w_full()
            .my_2()
            .px_4()
            .py_3()
            .rounded_xl()
            .bg(palette.code_block_bg)
            .border_1()
            .border_color(palette.border)
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .text_size(px(11.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(palette.ink_muted)
                    .child(language.clone()),
            )
            .child(
                div()
                    .font_family(palette.mono_font())
                    .text_size(px(13.5))
                    .line_height(px(21.))
                    .text_color(palette.ink)
                    .child(text_body),
            )
            .into_any_element(),
        _ => div()
            .w_full()
            .py(px(3.))
            .text_size(px(15.5))
            .line_height(px(25.))
            .text_color(palette.ink)
            .child(text_body)
            .into_any_element(),
    }
}
