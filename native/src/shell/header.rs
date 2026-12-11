use std::time::Duration;

use gpui::{prelude::*, *};

use crate::icons::{Icon, icon};
use crate::shell::{AppShell, SaveVisual};
use crate::theme::ThemePalette;

pub fn render_header(
    shell: &AppShell,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let sidebar_open = shell.data.sidebar_open;
    let active_page = shell.data.active_page();
    let folder_name = active_page.and_then(|p| shell.data.folder_name(p.folder_id.as_deref()));
    let page_title = active_page.map_or("Untitled", crate::workspace::Page::display_title);

    // When the sidebar is collapsed on macOS, add left padding so the toggle button clears traffic lights.
    let left_pad = if !sidebar_open && cfg!(target_os = "macos") {
        px(78.)
    } else {
        px(16.)
    };

    let mut left = div()
        .flex()
        .items_center()
        .gap_2()
        .min_w_0()
        .child(
            div()
                .id("header-toggle-sidebar")
                .cursor_pointer()
                .w(px(26.))
                .h(px(26.))
                .rounded_md()
                .flex()
                .items_center()
                .justify_center()
                .hover(move |s| s.bg(palette.subtle))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_sidebar(cx);
                }))
                .child(icon(Icon::Sidebar, px(15.), palette.ink_2)),
        );

    if !sidebar_open {
        left = left.child(
            div()
                .id("header-search-fallback")
                .cursor_pointer()
                .px_2()
                .py_1()
                .rounded_md()
                .bg(palette.subtle)
                .flex()
                .items_center()
                .gap_1p5()
                .text_xs()
                .text_color(palette.ink_2)
                .hover(move |s| s.bg(palette.subtle_hover).text_color(palette.ink))
                .on_click(cx.listener(|this, _, window, cx| {
                    this.open_search_palette(window, cx);
                }))
                .child(icon(Icon::Search, px(13.), palette.ink_muted))
                .child("Search ⌘K"),
        );
    }

    if let Some(folder) = folder_name {
        left = left
            .child(
                div()
                    .text_xs()
                    .text_color(palette.ink_muted)
                    .child(folder.to_owned()),
            )
            .child(div().text_xs().text_color(palette.ink_muted).child("/"));
    }

    left = left.child(
        div()
            .text_xs()
            .font_weight(FontWeight::MEDIUM)
            .text_color(palette.ink)
            .truncate()
            .child(page_title.to_owned()),
    );

    // Silent-on-idle save indicator showcasing GPUI's native `with_animation` frame timing!
    let right: AnyElement = match &shell.save_visual {
        SaveVisual::Idle => div().into_any_element(),
        SaveVisual::SavedFlash(seq) => div()
            .flex()
            .items_center()
            .gap_1()
            .text_xs()
            .text_color(palette.ink_muted)
            .child(icon(Icon::Check, px(12.), palette.ink_muted))
            .child("Saved")
            .with_animation(
                SharedString::from(format!("saved-flash-{seq}")),
                Animation::new(Duration::from_millis(2200)),
                |el, delta| {
                    let opacity = if delta < 0.72 {
                        1.0
                    } else {
                        (1.0 - (delta - 0.72) / 0.28).max(0.0)
                    };
                    el.opacity(opacity)
                },
            )
            .into_any_element(),
        SaveVisual::Error(msg) => div()
            .text_xs()
            .text_color(palette.danger)
            .child(format!("Save failed: {msg}"))
            .into_any_element(),
    };

    div()
        .id("workspace-header")
        .w_full()
        .h(px(46.))
        .flex_shrink_0()
        .pl(left_pad)
        .pr_4()
        .bg(palette.canvas)
        .flex()
        .items_center()
        .justify_between()
        .child(left)
        .child(right)
}
