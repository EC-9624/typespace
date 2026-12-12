use std::time::Duration;

use gpui::{prelude::*, *};

use crate::icons::{Icon, icon};
use crate::schema::plain_text_from_doc;
use crate::shell::AppShell;
use crate::theme::ThemePalette;

#[derive(Clone, Debug)]
pub enum PaletteRow {
    OpenPage {
        page_id: String,
        title: String,
        folder: Option<String>,
        snippet: String,
        is_current: bool,
    },
    CreatePage {
        title: String,
    },
}

pub fn build_palette_rows(shell: &AppShell, query: &str) -> Vec<PaletteRow> {
    let trimmed = query.trim();
    let needle = trimmed.to_lowercase();
    let mut rows = Vec::new();
    let mut exact_match = false;

    for page in &shell.data.pages {
        let title = page.display_title().to_owned();
        if !needle.is_empty() && title.to_lowercase() == needle {
            exact_match = true;
        }
        let folder = shell
            .data
            .folder_name(page.folder_id.as_deref())
            .map(str::to_owned);
        let body = plain_text_from_doc(&page.doc);
        let matches = needle.is_empty()
            || title.to_lowercase().contains(&needle)
            || folder
                .as_deref()
                .is_some_and(|f| f.to_lowercase().contains(&needle))
            || body.to_lowercase().contains(&needle);

        if matches {
            let snippet = truncate_chars(&body, 64);
            rows.push(PaletteRow::OpenPage {
                page_id: page.id.clone(),
                title,
                folder,
                snippet,
                is_current: page.id == shell.data.active_page_id,
            });
        }
    }

    if !trimmed.is_empty() && !exact_match {
        rows.push(PaletteRow::CreatePage {
            title: trimmed.to_owned(),
        });
    }

    rows
}

pub fn render_search_palette(
    search_input: &Entity<crate::text_input::TextInput>,
    rows: &[PaletteRow],
    active_index: usize,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let mut list = div()
        .id("search-results")
        .min_h_0()
        .max_h(px(320.))
        .overflow_y_scroll()
        .p_1p5()
        .flex()
        .flex_col()
        .gap_0p5();

    if rows.is_empty() {
        list = list.child(
            div()
                .px_3()
                .py_6()
                .text_center()
                .text_sm()
                .text_color(palette.ink_muted)
                .child("No matching notes"),
        );
    } else {
        for (idx, row) in rows.iter().enumerate() {
            let selected = idx == active_index;
            let item = match row {
                PaletteRow::OpenPage {
                    page_id,
                    title,
                    folder,
                    snippet,
                    is_current,
                } => {
                    let pid = page_id.clone();
                    let meta = match (folder.as_deref(), snippet.is_empty()) {
                        (Some(f), false) => format!("{f} · {snippet}"),
                        (Some(f), true) => f.to_owned(),
                        (None, false) => snippet.clone(),
                        (None, true) => "Empty note".to_owned(),
                    };

                    div()
                        .id(SharedString::from(format!("sr-{idx}")))
                        .cursor_pointer()
                        .px_3()
                        .py_2()
                        .rounded_lg()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .when(selected, |el| el.bg(palette.subtle))
                        .hover(move |s| s.bg(palette.subtle))
                        .on_mouse_move(cx.listener(move |this, _, _, cx| {
                            this.set_palette_index(idx, cx);
                        }))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.close_search_palette(window, cx);
                            this.select_page(&pid, window, cx);
                        }))
                        .child(icon(Icon::File, px(14.), palette.ink_muted))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap_0p5()
                                .child(
                                    div()
                                        .flex()
                                        .items_center()
                                        .gap_1p5()
                                        .child(
                                            div()
                                                .text_sm()
                                                .font_weight(FontWeight::MEDIUM)
                                                .text_color(palette.ink)
                                                .truncate()
                                                .child(title.clone()),
                                        )
                                        .when(*is_current, |el| {
                                            el.child(
                                                div()
                                                    .w(px(6.))
                                                    .h(px(6.))
                                                    .rounded_full()
                                                    .bg(palette.accent),
                                            )
                                        }),
                                )
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(palette.ink_muted)
                                        .truncate()
                                        .child(meta),
                                ),
                        )
                }
                PaletteRow::CreatePage { title } => {
                    let create_title = title.clone();
                    div()
                        .id(SharedString::from(format!("sr-create-{idx}")))
                        .cursor_pointer()
                        .px_3()
                        .py_2()
                        .rounded_lg()
                        .flex()
                        .items_center()
                        .gap_2()
                        .when(selected, |el| el.bg(palette.subtle))
                        .hover(move |s| s.bg(palette.subtle))
                        .on_mouse_move(cx.listener(move |this, _, _, cx| {
                            this.set_palette_index(idx, cx);
                        }))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.close_search_palette(window, cx);
                            this.create_page(None, create_title.clone(), window, cx);
                        }))
                        .child(icon(Icon::Plus, px(14.), palette.accent))
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(palette.accent)
                                .child(format!("Create \"{title}\"")),
                        )
                }
            };
            list = list.child(item);
        }
    }

    div()
        .id("search-palette-backdrop")
        .absolute()
        .inset_0()
        .bg(palette.scrim)
        .flex()
        .items_start()
        .justify_center()
        .pt(px(88.))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, window, cx| {
                this.close_search_palette(window, cx);
            }),
        )
        .child(
            div()
                .id("search-palette-card")
                .w(px(520.))
                .rounded_2xl()
                .bg(palette.elevated)
                .border_1()
                .border_color(palette.border_strong)
                .shadow_xl()
                .flex()
                .flex_col()
                .overflow_hidden()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .child(
                    div()
                        .px_3p5()
                        .py_2p5()
                        .border_b_1()
                        .border_color(palette.border)
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(icon(Icon::Search, px(15.), palette.ink_muted))
                        .child(div().flex_1().child(search_input.clone())),
                )
                .child(list)
                .with_animation(
                    "search-palette-enter",
                    Animation::new(Duration::from_millis(140)).with_easing(ease_out_quint()),
                    |el, delta| el.opacity(delta).mt(px(-8. * (1.0 - delta))),
                ),
        )
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.chars().count() <= max_chars {
        return cleaned;
    }
    let prefix: String = cleaned.chars().take(max_chars).collect();
    format!("{prefix}…")
}
