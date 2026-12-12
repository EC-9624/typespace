use std::time::Duration;

use gpui::{prelude::*, *};

use crate::icons::{Icon, icon};
use crate::shell::{AppShell, SaveVisual};
use crate::sync::events::SseConnectionState;
use crate::theme::ThemePalette;
use crate::theme_tokens::HEADER_HEIGHT;
use crate::ui::{ButtonVariant, StatusTone, button, icon_button, status_pill};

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
            icon_button("header-toggle-sidebar", Icon::Sidebar, palette)
                .icon_size(px(15.))
                .tooltip("Toggle sidebar (⌘\\)")
                .build()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.toggle_sidebar(cx);
                })),
        );

    if !sidebar_open {
        left = left.child(
            button("header-search-fallback", ButtonVariant::Subtle, palette)
                .border_0()
                .font_weight(FontWeight::NORMAL)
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

    // Silent-on-idle status indicator: completely quiet in local mode when idle,
    // and calm / subtle in HTTP sync mode (Synced flash, Reconnecting/Offline, or Conflict reload).
    let right: AnyElement = if shell.conflict.is_some() {
        div()
            .flex()
            .items_center()
            .gap_2()
            .child(status_pill(
                "Updated elsewhere",
                None,
                StatusTone::Danger,
                palette,
            ))
            .child(
                button("header-conflict-reload", ButtonVariant::Subtle, palette)
                    .py_0p5()
                    .border_color(palette.border_strong)
                    .text_color(palette.ink)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.resolve_conflict_use_server(cx);
                    }))
                    .child("Reload latest"),
            )
            .into_any_element()
    } else {
        match &shell.save_visual {
            SaveVisual::SavedFlash(seq) => {
                render_flash("saved-flash", *seq, "Saved", StatusTone::Muted, palette)
            }
            SaveVisual::SyncedFlash(seq) => {
                render_flash("synced-flash", *seq, "Synced", StatusTone::Accent, palette)
            }
            SaveVisual::Offline => status_pill(
                "Offline · saved locally",
                None,
                StatusTone::Muted,
                palette,
            )
            .into_any_element(),
            SaveVisual::Error(msg) => status_pill(
                format!("Save failed: {msg}"),
                None,
                StatusTone::Danger,
                palette,
            )
            .into_any_element(),
            SaveVisual::Idle => match shell.connection_state {
                Some(SseConnectionState::Reconnecting) => {
                    status_pill("Reconnecting…", None, StatusTone::Muted, palette)
                        .into_any_element()
                }
                Some(SseConnectionState::Disconnected) => {
                    status_pill("Offline", None, StatusTone::Muted, palette).into_any_element()
                }
                None
                | Some(SseConnectionState::Connecting | SseConnectionState::Connected) => {
                    div().into_any_element()
                }
            },
        }
    };

    div()
        .id("workspace-header")
        .w_full()
        .h(px(HEADER_HEIGHT))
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

fn render_flash(
    id_prefix: &'static str,
    seq: u64,
    label: &'static str,
    tone: StatusTone,
    palette: ThemePalette,
) -> AnyElement {
    status_pill(label, Some(Icon::Check), tone, palette)
        .with_animation(
            SharedString::from(format!("{id_prefix}-{seq}")),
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
        .into_any_element()
}
