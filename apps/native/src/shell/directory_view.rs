use gpui::{prelude::*, *};

use crate::schema::plain_text_from_doc;
use crate::shell::sidebar::{
    DraggedFolder, DraggedPage, FolderDragGhost, PageDragGhost, build_dragged_folder,
};
use crate::shell::AppShell;
use crate::workspace::{DirectoryLayout, Folder, Page};
use typespace_ui::theme_tokens::{RADIUS_LG, RADIUS_MD, RADIUS_XL};
use typespace_ui::{ButtonVariant, Icon, ThemePalette, button, icon, icon_button};

pub fn render_directory_view(
    shell: &AppShell,
    folder_id: Option<&str>,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let dir_title: SharedString = folder_id
        .and_then(|id| shell.data.folder_name(Some(id)))
        .unwrap_or("Workspace")
        .to_owned()
        .into();
    let target_dir_note = folder_id.map(str::to_owned);
    let target_dir_folder = folder_id.map(str::to_owned);
    let layout = shell.data.directory_layout;
    let (subfolders, pages) = shell.data.directory_children(folder_id);

    let header = div()
        .w_full()
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .pb_4()
        .border_b_1()
        .border_color(palette.border)
        .child(
            div()
                .flex()
                .items_center()
                .gap_2p5()
                .min_w_0()
                .child(icon(Icon::FolderOpen, px(20.), palette.ink_muted))
                .child(
                    div()
                        .text_size(px(26.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(palette.ink)
                        .truncate()
                        .child(dir_title),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .flex_shrink_0()
                .child(
                    button("dir-new-note", ButtonVariant::Subtle, palette)
                        .px(px(10.))
                        .py(px(5.))
                        .rounded(px(RADIUS_MD))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.create_page(target_dir_note.clone(), String::new(), window, cx);
                        }))
                        .child(icon(Icon::Plus, px(13.), palette.ink_2))
                        .child("New Note"),
                )
                .child(
                    button("dir-new-folder", ButtonVariant::Ghost, palette)
                        .px(px(10.))
                        .py(px(5.))
                        .rounded(px(RADIUS_MD))
                        .border_color(palette.border)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.create_folder_in(target_dir_folder.clone(), cx);
                        }))
                        .child(icon(Icon::FolderPlus, px(13.), palette.ink_2))
                        .child("New Folder"),
                )
                .child(render_layout_toggle(layout, palette, cx)),
        );

    let body: AnyElement = if subfolders.is_empty() && pages.is_empty() {
        render_empty_state(folder_id, palette, cx).into_any_element()
    } else {
        match layout {
            DirectoryLayout::List => {
                render_list_layout(shell, &subfolders, &pages, palette, cx).into_any_element()
            }
            DirectoryLayout::Grid => {
                render_grid_layout(shell, &subfolders, &pages, palette, cx).into_any_element()
            }
        }
    };

    div()
        .w_full()
        .flex()
        .justify_center()
        .px_10()
        .pt_10()
        .pb_24()
        .child(
            div()
                .w_full()
                .max_w(px(760.))
                .flex()
                .flex_col()
                .gap_6()
                .child(header)
                .child(body),
        )
}

fn render_layout_toggle(
    layout: DirectoryLayout,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    div()
        .p(px(2.))
        .rounded(px(RADIUS_MD))
        .bg(palette.subtle)
        .border_1()
        .border_color(palette.border)
        .flex()
        .items_center()
        .gap_0p5()
        .child(
            icon_button("dir-layout-list", Icon::List, palette)
                .size(px(24.))
                .icon_size(px(13.))
                .muted(layout != DirectoryLayout::List)
                .active(layout == DirectoryLayout::List)
                .tooltip("List view")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.set_directory_layout(DirectoryLayout::List, cx);
                })),
        )
        .child(
            icon_button("dir-layout-grid", Icon::Grid, palette)
                .size(px(24.))
                .icon_size(px(13.))
                .muted(layout != DirectoryLayout::Grid)
                .active(layout == DirectoryLayout::Grid)
                .tooltip("Grid view")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.set_directory_layout(DirectoryLayout::Grid, cx);
                })),
        )
}

fn render_empty_state(
    folder_id: Option<&str>,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let target_note = folder_id.map(str::to_owned);
    let target_folder = folder_id.map(str::to_owned);
    let heading = if folder_id.is_some() {
        "This folder is empty"
    } else {
        "Your workspace is empty"
    };

    div()
        .w_full()
        .py_12()
        .px_6()
        .rounded(px(RADIUS_XL))
        .bg(palette.subtle)
        .border_1()
        .border_color(palette.border)
        .flex()
        .flex_col()
        .items_center()
        .gap_3()
        .child(icon(Icon::FolderOpen, px(24.), palette.ink_muted))
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::MEDIUM)
                .text_color(palette.ink_2)
                .child(heading),
        )
        .child(
            div()
                .text_xs()
                .text_color(palette.ink_muted)
                .child("Create a note or organize with a subfolder."),
        )
        .child(
            div()
                .pt_2()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    button("dir-empty-new-note", ButtonVariant::Accent, palette)
                        .px(px(12.))
                        .py(px(6.))
                        .rounded(px(RADIUS_MD))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.create_page(target_note.clone(), String::new(), window, cx);
                        }))
                        .child(icon(Icon::Plus, px(13.), palette.elevated))
                        .child("New Note"),
                )
                .child(
                    button("dir-empty-new-folder", ButtonVariant::Subtle, palette)
                        .px(px(12.))
                        .py(px(6.))
                        .rounded(px(RADIUS_MD))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.create_folder_in(target_folder.clone(), cx);
                        }))
                        .child(icon(Icon::FolderPlus, px(13.), palette.ink_2))
                        .child("New Folder"),
                ),
        )
}

fn render_list_layout(
    shell: &AppShell,
    subfolders: &[&Folder],
    pages: &[&Page],
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let total_items = subfolders.len() + pages.len();
    let mut list = div()
        .w_full()
        .rounded(px(RADIUS_LG))
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border)
        .overflow_hidden()
        .flex()
        .flex_col();

    let mut row_index = 0usize;
    for &folder in subfolders {
        list = list.child(render_list_folder_row(shell, folder, palette, cx));
        row_index += 1;
        if row_index < total_items {
            list = list.child(div().w_full().h(px(1.)).bg(palette.border));
        }
    }
    for &page in pages {
        list = list.child(render_list_page_row(page, palette, cx));
        row_index += 1;
        if row_index < total_items {
            list = list.child(div().w_full().h(px(1.)).bg(palette.border));
        }
    }

    list
}

fn render_list_folder_row(
    shell: &AppShell,
    folder: &Folder,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let folder_id: SharedString = folder.id.clone().into();
    let fid_click = folder_id.clone();
    let fid_page_guard = folder_id.clone();
    let fid_page_drop = folder_id.clone();
    let fid_folder_guard = folder_id.clone();
    let fid_folder_drop = folder_id.clone();
    let dragged_folder = build_dragged_folder(shell, folder);

    let (child_folders, child_pages) = shell.data.directory_children(Some(&folder.id));
    let summary = format_child_count(child_folders.len(), child_pages.len());

    div()
        .id(SharedString::from(format!("dir-list-folder-{folder_id}")))
        .w_full()
        .px_3p5()
        .py_2p5()
        .border_1()
        .border_color(gpui::transparent_black())
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .hover(move |s| s.bg(palette.subtle))
        .on_drag(dragged_folder, move |drag, _, _, cx| {
            let name = drag.name.clone();
            cx.new(|_| FolderDragGhost { name, palette })
        })
        .drag_over::<DraggedPage>(move |style, drag, _, _| {
            if drag.folder_id.as_ref() == Some(&fid_page_guard) {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedPage, _, cx| {
            this.move_page_to_folder(drag.page_id.as_ref(), Some(fid_page_drop.to_string()), cx);
        }))
        .drag_over::<DraggedFolder>(move |style, drag, _, _| {
            if drag.parent_id.as_ref() == Some(&fid_folder_guard)
                || drag.blocked_targets.iter().any(|id| id == &fid_folder_guard)
            {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedFolder, _, cx| {
            this.move_folder_to(
                drag.folder_id.as_ref(),
                Some(fid_folder_drop.to_string()),
                cx,
            );
        }))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.select_directory(Some(fid_click.to_string()), cx);
        }))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_2p5()
                .child(icon(Icon::Folder, px(15.), palette.ink_2))
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(palette.ink)
                        .truncate()
                        .child(folder.name.clone()),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .flex_shrink_0()
                .child(
                    div()
                        .text_xs()
                        .text_color(palette.ink_muted)
                        .child(summary),
                )
                .child(icon(Icon::ChevronRight, px(12.), palette.ink_muted)),
        )
}

fn render_list_page_row(
    page: &Page,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let page_id: SharedString = page.id.clone().into();
    let pid_click = page_id.clone();
    let display_title: SharedString = page.display_title().to_owned().into();
    let drag_title = display_title.clone();
    let drag_folder_id: Option<SharedString> = page.folder_id.clone().map(Into::into);
    let snippet = snippet_from_page(page, 92);

    div()
        .id(SharedString::from(format!("dir-list-page-{page_id}")))
        .w_full()
        .px_3p5()
        .py_2p5()
        .border_1()
        .border_color(gpui::transparent_black())
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_between()
        .gap_3()
        .hover(move |s| s.bg(palette.subtle))
        .on_drag(
            DraggedPage {
                page_id,
                folder_id: drag_folder_id,
                title: drag_title,
            },
            move |drag, _, _, cx| {
                let title = drag.title.clone();
                cx.new(|_| PageDragGhost { title, palette })
            },
        )
        .on_click(cx.listener(move |this, _, window, cx| {
            this.select_page(pid_click.as_ref(), window, cx);
        }))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_2p5()
                .child(icon(page.kind.descriptor().icon, px(14.), palette.ink_muted))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_baseline()
                        .gap_2p5()
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(palette.ink)
                                .truncate()
                                .child(display_title),
                        )
                        .when(!snippet.is_empty(), |el| {
                            el.child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_xs()
                                    .text_color(palette.ink_muted)
                                    .truncate()
                                    .child(snippet),
                            )
                        }),
                ),
        )
}

fn render_grid_layout(
    shell: &AppShell,
    subfolders: &[&Folder],
    pages: &[&Page],
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let mut grid = div().w_full().flex().flex_wrap().gap_3();

    for &folder in subfolders {
        grid = grid.child(render_grid_folder_card(shell, folder, palette, cx));
    }
    for &page in pages {
        grid = grid.child(render_grid_page_card(page, palette, cx));
    }

    grid
}

fn render_grid_folder_card(
    shell: &AppShell,
    folder: &Folder,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let folder_id: SharedString = folder.id.clone().into();
    let fid_click = folder_id.clone();
    let fid_page_guard = folder_id.clone();
    let fid_page_drop = folder_id.clone();
    let fid_folder_guard = folder_id.clone();
    let fid_folder_drop = folder_id.clone();
    let dragged_folder = build_dragged_folder(shell, folder);

    let (child_folders, child_pages) = shell.data.directory_children(Some(&folder.id));
    let summary = format_child_count(child_folders.len(), child_pages.len());

    div()
        .id(SharedString::from(format!("dir-grid-folder-{folder_id}")))
        .w(px(244.))
        .h(px(116.))
        .p_3p5()
        .rounded(px(RADIUS_LG))
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border)
        .cursor_pointer()
        .flex()
        .flex_col()
        .justify_between()
        .hover(move |s| s.bg(palette.subtle))
        .on_drag(dragged_folder, move |drag, _, _, cx| {
            let name = drag.name.clone();
            cx.new(|_| FolderDragGhost { name, palette })
        })
        .drag_over::<DraggedPage>(move |style, drag, _, _| {
            if drag.folder_id.as_ref() == Some(&fid_page_guard) {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedPage, _, cx| {
            this.move_page_to_folder(drag.page_id.as_ref(), Some(fid_page_drop.to_string()), cx);
        }))
        .drag_over::<DraggedFolder>(move |style, drag, _, _| {
            if drag.parent_id.as_ref() == Some(&fid_folder_guard)
                || drag.blocked_targets.iter().any(|id| id == &fid_folder_guard)
            {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedFolder, _, cx| {
            this.move_folder_to(
                drag.folder_id.as_ref(),
                Some(fid_folder_drop.to_string()),
                cx,
            );
        }))
        .on_click(cx.listener(move |this, _, _, cx| {
            this.select_directory(Some(fid_click.to_string()), cx);
        }))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .min_w_0()
                .child(icon(Icon::Folder, px(16.), palette.ink_2))
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(palette.ink)
                        .truncate()
                        .child(folder.name.clone()),
                ),
        )
        .child(
            div()
                .text_xs()
                .text_color(palette.ink_muted)
                .child(summary),
        )
}

fn render_grid_page_card(
    page: &Page,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let page_id: SharedString = page.id.clone().into();
    let pid_click = page_id.clone();
    let display_title: SharedString = page.display_title().to_owned().into();
    let drag_title = display_title.clone();
    let drag_folder_id: Option<SharedString> = page.folder_id.clone().map(Into::into);
    let snippet = snippet_from_page(page, 110);
    let preview = if snippet.is_empty() {
        "Empty note".to_owned()
    } else {
        snippet
    };

    div()
        .id(SharedString::from(format!("dir-grid-page-{page_id}")))
        .w(px(244.))
        .h(px(116.))
        .p_3p5()
        .rounded(px(RADIUS_LG))
        .bg(palette.elevated)
        .border_1()
        .border_color(palette.border)
        .cursor_pointer()
        .flex()
        .flex_col()
        .gap_2()
        .overflow_hidden()
        .hover(move |s| s.bg(palette.subtle))
        .on_drag(
            DraggedPage {
                page_id,
                folder_id: drag_folder_id,
                title: drag_title,
            },
            move |drag, _, _, cx| {
                let title = drag.title.clone();
                cx.new(|_| PageDragGhost { title, palette })
            },
        )
        .on_click(cx.listener(move |this, _, window, cx| {
            this.select_page(pid_click.as_ref(), window, cx);
        }))
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .min_w_0()
                .child(icon(page.kind.descriptor().icon, px(14.), palette.ink_muted))
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(palette.ink)
                        .truncate()
                        .child(display_title),
                ),
        )
        .child(
            div()
                .flex_1()
                .min_h_0()
                .overflow_hidden()
                .text_xs()
                .line_height(px(17.))
                .text_color(palette.ink_muted)
                .child(preview),
        )
}

fn format_child_count(folders: usize, pages: usize) -> String {
    match (folders, pages) {
        (0, 0) => "Empty".to_owned(),
        (f, 0) => pluralize(f, "folder", "folders"),
        (0, p) => pluralize(p, "note", "notes"),
        (f, p) => format!(
            "{} · {}",
            pluralize(f, "folder", "folders"),
            pluralize(p, "note", "notes")
        ),
    }
}

fn pluralize(count: usize, singular: &str, plural: &str) -> String {
    if count == 1 {
        format!("1 {singular}")
    } else {
        format!("{count} {plural}")
    }
}

fn snippet_from_page(page: &Page, max_chars: usize) -> String {
    let raw = plain_text_from_doc(&page.doc);
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let prefix: String = collapsed.chars().take(max_chars).collect();
    format!("{prefix}…")
}

#[cfg(test)]
mod tests {
    use super::format_child_count;

    #[test]
    fn format_child_count_handles_zero_singular_and_plural() {
        assert_eq!(format_child_count(0, 0), "Empty");
        assert_eq!(format_child_count(1, 0), "1 folder");
        assert_eq!(format_child_count(3, 0), "3 folders");
        assert_eq!(format_child_count(0, 1), "1 note");
        assert_eq!(format_child_count(0, 4), "4 notes");
        assert_eq!(format_child_count(1, 2), "1 folder · 2 notes");
    }
}
