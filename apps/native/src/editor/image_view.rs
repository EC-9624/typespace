use std::path::PathBuf;

use gpui::{prelude::*, *};

use crate::editor::ProseEditor;
use crate::editor::media::{ImageResizeState, ResizeSide};
use crate::icons::{Icon, icon};
use crate::text_input::TextInput;
use crate::theme::ThemePalette;

pub struct ImageBlockProps<'a> {
    pub row_index: usize,
    pub node_pos: usize,
    pub src: &'a SharedString,
    pub caption: &'a SharedString,
    pub width_pct: u8,
    pub prose_width: Pixels,
    pub live_resize: Option<&'a ImageResizeState>,
    pub url_input: Option<&'a Entity<TextInput>>,
    pub caption_input: Option<&'a Entity<TextInput>>,
    pub cached_path: Option<&'a PathBuf>,
    pub is_loading: bool,
    pub load_failed: bool,
    pub palette: ThemePalette,
}

/// Render an `image_block` — either the dashed empty upload/link bar or the
/// centered resizable image frame with left/right drag handles and caption.
pub fn render_image_block(
    props: ImageBlockProps<'_>,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    if props.src.is_empty() {
        return render_empty_image_bar(props, cx);
    }
    render_loaded_image(props, cx)
}

fn render_empty_image_bar(
    props: ImageBlockProps<'_>,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    let palette = props.palette;
    let row_index = props.row_index;
    let node_pos = props.node_pos;

    let content: AnyElement = if let Some(input) = props.url_input {
        div()
            .w_full()
            .h(px(44.))
            .px_3p5()
            .flex()
            .items_center()
            .gap_2()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(icon(Icon::Link, px(14.), palette.ink_muted))
            .child(div().flex_1().min_w_0().child(input.clone()))
            .child(
                div()
                    .id(SharedString::from(format!("img-url-apply-{row_index}")))
                    .cursor_pointer()
                    .px_2()
                    .py_0p5()
                    .rounded_md()
                    .text_xs()
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(palette.ink_2)
                    .hover(move |s| s.bg(palette.subtle_hover).text_color(palette.ink))
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.submit_image_url_input(window, cx);
                    }))
                    .child("Apply"),
            )
            .child(
                div()
                    .id(SharedString::from(format!("img-url-cancel-{row_index}")))
                    .cursor_pointer()
                    .w(px(22.))
                    .h(px(22.))
                    .rounded_md()
                    .flex()
                    .items_center()
                    .justify_center()
                    .hover(move |s| s.bg(palette.subtle_hover))
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.cancel_inline_input(window, cx);
                    }))
                    .child(icon(Icon::Close, px(12.), palette.ink_muted)),
            )
            .into_any_element()
    } else {
        div()
            .w_full()
            .h(px(44.))
            .px_3p5()
            .flex()
            .items_center()
            .justify_between()
            .gap_3()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(
                div()
                    .id(SharedString::from(format!("img-pick-{row_index}")))
                    .cursor_pointer()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .items_center()
                    .gap_2p5()
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.open_image_picker_for_block(node_pos, window, cx);
                    }))
                    .child(icon(Icon::Image, px(14.), palette.ink_muted))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(palette.ink_2)
                            .child("Add an image"),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(palette.ink_muted)
                            .child("or drop a file"),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1()
                    .child(
                        div()
                            .id(SharedString::from(format!("img-paste-link-{row_index}")))
                            .cursor_pointer()
                            .px_2()
                            .py_1()
                            .rounded_md()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(palette.ink_muted)
                            .hover(move |s| s.bg(palette.subtle_hover).text_color(palette.ink))
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.open_image_url_input(node_pos, window, cx);
                            }))
                            .child("Paste link"),
                    )
                    .child(
                        div()
                            .id(SharedString::from(format!("img-empty-rm-{row_index}")))
                            .cursor_pointer()
                            .w(px(22.))
                            .h(px(22.))
                            .rounded_md()
                            .flex()
                            .items_center()
                            .justify_center()
                            .hover(move |s| s.bg(palette.subtle_hover))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.delete_block(row_index, cx);
                            }))
                            .child(icon(Icon::Close, px(12.), palette.ink_muted)),
                    ),
            )
            .into_any_element()
    };

    div()
        .id(SharedString::from(format!("block-img-empty-{row_index}")))
        .my_3()
        .w_full()
        .rounded_xl()
        .border_1()
        .border_dashed()
        .border_color(palette.border_strong)
        .hover(move |s| s.bg(palette.subtle))
        .on_drop(cx.listener(move |this, paths: &ExternalPaths, _, cx| {
            this.replace_image_from_drop(node_pos, paths, cx);
        }))
        .child(content)
        .into_any_element()
}

fn render_loaded_image(props: ImageBlockProps<'_>, cx: &mut Context<ProseEditor>) -> AnyElement {
    let palette = props.palette;
    let row_index = props.row_index;
    let node_pos = props.node_pos;
    let effective_width = props.live_resize.map_or(props.width_pct, |r| r.current_width);
    let width_ratio = (f32::from(effective_width) / 100.0).clamp(0.42, 1.0);
    // GPUI's `Img` only computes intrinsic aspect-ratio height when given an explicit `px(...)` width.
    let display_w = (props.prose_width * width_ratio).max(px(180.));
    let inner_w = (display_w - px(2.)).max(px(160.));
    let is_resizing = props.live_resize.is_some();

    let action_pill = div()
        .absolute()
        .top_2p5()
        .right_2p5()
        .p_0p5()
        .rounded_full()
        .bg(palette.bubble_bg)
        .border_1()
        .border_color(palette.bubble_border)
        .shadow_md()
        .flex()
        .items_center()
        .gap_0p5()
        .opacity(0.0)
        .group_hover("image-card", |s| s.opacity(1.0))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .child(
            div()
                .id(SharedString::from(format!("img-replace-{row_index}")))
                .cursor_pointer()
                .h(px(20.))
                .px_2()
                .rounded_full()
                .flex()
                .items_center()
                .text_size(px(11.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(palette.bubble_ink)
                .hover(move |s| s.bg(palette.bubble_hover))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.clear_image_src(node_pos, cx);
                }))
                .child("Replace"),
        )
        .child(
            div()
                .id(SharedString::from(format!("img-rm-{row_index}")))
                .cursor_pointer()
                .w(px(20.))
                .h(px(20.))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .hover(move |s| s.bg(palette.bubble_hover))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.delete_block(row_index, cx);
                }))
                .child(icon(Icon::Close, px(11.), palette.bubble_ink)),
        );

    let resize_handle = |side: ResizeSide, id_suffix: &'static str| {
        let base = div()
            .id(SharedString::from(format!("img-rz-{row_index}-{id_suffix}")))
            .absolute()
            .top_0()
            .bottom_0()
            .w(px(16.))
            .flex()
            .items_center()
            .justify_center()
            .cursor_ew_resize()
            .opacity(if is_resizing { 1.0 } else { 0.0 })
            .group_hover("image-card", |s| s.opacity(1.0))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    if event.click_count >= 2 {
                        this.set_image_width(node_pos, 100, cx);
                    } else {
                        this.start_image_resize(
                            node_pos,
                            side,
                            event.position.x,
                            effective_width,
                            cx,
                        );
                    }
                }),
            )
            .child(
                div()
                    .w(px(4.))
                    .h(px(44.))
                    .rounded_full()
                    .bg(palette.bubble_bg)
                    .border_1()
                    .border_color(palette.bubble_border),
            );
        match side {
            ResizeSide::Left => base.left_0(),
            ResizeSide::Right => base.right_0(),
        }
    };

    let left_handle = resize_handle(ResizeSide::Left, "l");
    let right_handle = resize_handle(ResizeSide::Right, "r");
    let media = render_image_media(
        row_index,
        props.src,
        props.cached_path,
        props.is_loading,
        props.load_failed,
        inner_w,
        palette,
    );
    let caption_el = render_image_caption(&props, cx);

    div()
        .id(SharedString::from(format!("block-img-{row_index}")))
        .group("image-card")
        .my_3()
        .w_full()
        .flex()
        .flex_col()
        .items_center()
        .on_drop(cx.listener(move |this, paths: &ExternalPaths, _, cx| {
            this.replace_image_from_drop(node_pos, paths, cx);
        }))
        .child(
            div()
                .w(display_w)
                .flex()
                .flex_col()
                .items_center()
                .child(
                    div()
                        .relative()
                        .w_full()
                        .rounded_xl()
                        .overflow_hidden()
                        .border_1()
                        .border_color(if is_resizing {
                            palette.accent
                        } else {
                            palette.border
                        })
                        .bg(palette.subtle)
                        .child(media)
                        .child(action_pill)
                        .child(left_handle)
                        .child(right_handle)
                        .when(is_resizing, |el| {
                            el.child(render_size_pill(effective_width, palette))
                        }),
                )
                .child(caption_el),
        )
        .into_any_element()
}

fn render_image_media(
    row_index: usize,
    src: &SharedString,
    cached_path: Option<&PathBuf>,
    is_loading: bool,
    load_failed: bool,
    inner_w: Pixels,
    palette: ThemePalette,
) -> AnyElement {
    if let Some(cached) = cached_path
        && cached.exists()
    {
        return img(cached.clone())
            .id(SharedString::from(format!("img-media-{row_index}")))
            .w(inner_w)
            .rounded_xl()
            .object_fit(ObjectFit::Contain)
            .with_fallback(move || image_fallback(inner_w, "Unable to display image", palette))
            .into_any_element();
    }
    let path = PathBuf::from(src.as_ref());
    if path.exists() {
        return img(path)
            .id(SharedString::from(format!("img-media-{row_index}")))
            .w(inner_w)
            .rounded_xl()
            .object_fit(ObjectFit::Contain)
            .with_fallback(move || image_fallback(inner_w, "Unable to display image", palette))
            .into_any_element();
    }
    if is_loading {
        return image_fallback(inner_w, "Loading image…", palette);
    }
    if load_failed {
        return image_fallback(inner_w, "Unable to load remote image", palette);
    }
    if src.starts_with("http://") || src.starts_with("https://") {
        return img(src.clone())
            .id(SharedString::from(format!("img-media-{row_index}")))
            .w(inner_w)
            .rounded_xl()
            .object_fit(ObjectFit::Contain)
            .with_fallback(move || {
                image_fallback(inner_w, "Unable to load remote image URL", palette)
            })
            .into_any_element();
    }
    image_fallback(inner_w, format!("Image not found: {src}"), palette)
}

fn image_fallback(
    width: Pixels,
    message: impl Into<SharedString>,
    palette: ThemePalette,
) -> AnyElement {
    div()
        .w(width)
        .py_6()
        .px_4()
        .rounded_xl()
        .bg(palette.subtle)
        .flex()
        .items_center()
        .justify_center()
        .gap_2()
        .text_xs()
        .text_color(palette.ink_muted)
        .child(icon(Icon::Image, px(14.), palette.ink_muted))
        .child(message.into())
        .into_any_element()
}

fn render_size_pill(width_pct: u8, palette: ThemePalette) -> impl IntoElement {
    div()
        .absolute()
        .bottom_2p5()
        .left_0()
        .right_0()
        .flex()
        .justify_center()
        .child(
            div()
                .px_2()
                .py_0p5()
                .rounded_full()
                .bg(palette.bubble_bg)
                .border_1()
                .border_color(palette.bubble_border)
                .shadow_md()
                .text_size(px(11.))
                .font_weight(FontWeight::MEDIUM)
                .text_color(palette.bubble_ink)
                .child(format!("{width_pct}%")),
        )
}

fn render_image_caption(
    props: &ImageBlockProps<'_>,
    cx: &mut Context<ProseEditor>,
) -> AnyElement {
    if let Some(input) = props.caption_input {
        return div()
            .w_full()
            .mt_1p5()
            .px_2()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .child(input.clone())
            .into_any_element();
    }
    let palette = props.palette;
    let node_pos = props.node_pos;
    let current_cap = props.caption.clone();
    let is_empty_cap = current_cap.is_empty();
    div()
        .id(SharedString::from(format!("img-cap-{}", props.row_index)))
        .w_full()
        .mt_1p5()
        .cursor_text()
        .flex()
        .justify_center()
        .opacity(if is_empty_cap { 0.0 } else { 1.0 })
        .group_hover("image-card", |s| s.opacity(1.0))
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_click(cx.listener(move |this, _, window, cx| {
            this.open_image_caption_input(node_pos, current_cap.as_ref(), window, cx);
        }))
        .child(
            div()
                .text_xs()
                .text_color(if is_empty_cap {
                    palette.ink_muted
                } else {
                    palette.ink_2
                })
                .child(if is_empty_cap {
                    SharedString::from("Add a caption…")
                } else {
                    props.caption.clone()
                }),
        )
        .into_any_element()
}
