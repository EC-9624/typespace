use gpui::{prelude::*, *};

use crate::shell::{AppShell, OpenMenu};
use crate::workspace::{DropPosition, Page};
use typespace_ui::theme_tokens::{RADIUS_MD, SIDEBAR_WIDTH};
use typespace_ui::{
    ButtonVariant, Icon, MenuRowTone, ThemeMode, ThemePalette, button, icon, icon_button,
    menu_divider, menu_row, menu_section_label, popover,
};

/// Payload carried by GPUI drag-and-drop when dragging a sidebar page row.
#[derive(Clone, Debug)]
struct DraggedPage {
    page_id: SharedString,
    folder_id: Option<SharedString>,
    title: SharedString,
}

struct PageDragGhost {
    title: SharedString,
    palette: ThemePalette,
}

impl Render for PageDragGhost {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .w(px(216.))
            .px_2p5()
            .py_1p5()
            .rounded(px(RADIUS_MD))
            .bg(self.palette.elevated)
            .border_1()
            .border_color(self.palette.accent)
            .shadow_md()
            .flex()
            .items_center()
            .gap_2()
            .text_sm()
            .font_weight(FontWeight::MEDIUM)
            .text_color(self.palette.ink)
            .child(icon(Icon::File, px(13.), self.palette.accent))
            .child(div().flex_1().min_w_0().truncate().child(self.title.clone()))
    }
}

pub fn render_sidebar(
    shell: &AppShell,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let mut tree = div()
        .id("sidebar-tree")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .px_2p5()
        .pb_3()
        .flex()
        .flex_col()
        .gap_0p5();

    let is_dragging = cx.has_active_drag();

    // Folders + nested pages (borrowed directly — zero cloning of pages/docs per frame)
    for folder in &shell.data.folders {
        let folder_id: SharedString = folder.id.clone().into();
        let fid_add = folder_id.clone();
        let fid_guard = folder_id.clone();
        let fid_drop = folder_id.clone();
        let fid_section = folder_id.clone();
        let fid_toggle = folder_id.clone();
        let is_open = folder.is_open;
        let chevron = if is_open {
            Icon::ChevronDown
        } else {
            Icon::ChevronRight
        };

        let folder_row = div()
            .id(SharedString::from(format!("folder-{folder_id}")))
            .group("folder-row")
            .flex_shrink_0()
            .flex()
            .items_center()
            .justify_between()
            .px_2()
            .py_1()
            .rounded(px(RADIUS_MD))
            .border_1()
            .border_color(gpui::transparent_black())
            .cursor_pointer()
            .hover(move |s| s.bg(palette.subtle_hover))
            .drag_over::<DraggedPage>(move |style, drag, _, _| {
                if drag.folder_id.as_ref() == Some(&fid_guard) {
                    style
                } else {
                    style.bg(palette.accent_soft).border_color(palette.accent)
                }
            })
            .on_drop(cx.listener(move |this, drag: &DraggedPage, _, cx| {
                this.move_page_to_folder(drag.page_id.as_ref(), Some(fid_drop.to_string()), cx);
            }))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.toggle_folder(fid_toggle.as_ref(), cx);
            }))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_1p5()
                    .min_w_0()
                    .child(icon(chevron, px(12.), palette.ink_muted))
                    .child(icon(Icon::Folder, px(13.), palette.ink_muted))
                    .child(
                        div()
                            .text_xs()
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(palette.ink_2)
                            .truncate()
                            .child(folder.name.clone()),
                    ),
            )
            .child(
                icon_button(
                    SharedString::from(format!("folder-add-{folder_id}")),
                    Icon::Plus,
                    palette,
                )
                .size(px(20.))
                .icon_size(px(12.))
                .muted(true)
                .hover_bg(palette.subtle)
                .tooltip("New page in folder")
                .stop_propagation()
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.create_page(Some(fid_add.to_string()), String::new(), window, cx);
                })),
            );

        let mut folder_section = div()
            .id(SharedString::from(format!("folder-section-{folder_id}")))
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap_0p5()
            .on_drop(cx.listener(move |this, drag: &DraggedPage, _, cx| {
                this.move_page_to_folder(
                    drag.page_id.as_ref(),
                    Some(fid_section.to_string()),
                    cx,
                );
            }))
            .child(folder_row);

        if is_open {
            for page in shell
                .data
                .pages
                .iter()
                .filter(|p| p.folder_id.as_deref() == Some(folder.id.as_str()))
            {
                folder_section =
                    folder_section.child(render_page_row(shell, page, true, is_dragging, palette, cx));
            }
        }

        tree = tree.child(folder_section);
    }

    // Root unfiled pages + trailing root drop zone
    let mut root_pages = shell
        .data
        .pages
        .iter()
        .filter(|p| p.folder_id.is_none())
        .peekable();
    let has_root_pages = root_pages.peek().is_some();
    let last_root_page_id: Option<String> = shell
        .data
        .pages
        .iter()
        .rev()
        .find(|p| p.folder_id.is_none())
        .map(|p| p.id.clone());

    let mut root_section = div()
        .id("sidebar-root-section")
        .flex_grow(1.0)
        .flex_shrink_0()
        .flex()
        .flex_col()
        .gap_0p5()
        .on_drop(cx.listener(|this, drag: &DraggedPage, _, cx| {
            this.drop_page_to_root(drag.page_id.as_ref(), cx);
        }));

    if has_root_pages {
        root_section = root_section.child(
            div()
                .id("sidebar-root-divider")
                .flex_shrink_0()
                .my_2()
                .mx_1()
                .h(px(1.))
                .bg(palette.border),
        );
        for page in root_pages {
            root_section =
                root_section.child(render_page_row(shell, page, false, is_dragging, palette, cx));
        }
    }

    let root_drop_zone = div()
        .id("sidebar-root-drop-zone")
        .flex_grow(1.0)
        .flex_shrink_0()
        .min_h(px(56.))
        .w_full()
        .mt_1()
        .rounded(px(RADIUS_MD))
        .border_1()
        .border_color(gpui::transparent_black())
        .drag_over::<DraggedPage>(move |style, drag, _, _| {
            if drag.folder_id.is_none()
                && last_root_page_id.as_deref() == Some(drag.page_id.as_ref())
            {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(|this, drag: &DraggedPage, _, cx| {
            this.drop_page_to_root(drag.page_id.as_ref(), cx);
        }));

    root_section = root_section.child(root_drop_zone);
    tree = tree.child(root_section);

    let (theme_icon, theme_label) = match palette.mode {
        ThemeMode::Light => (Icon::Moon, "Dark mode"),
        ThemeMode::Dark => (Icon::Sun, "Light mode"),
    };

    div()
        .id("sidebar")
        .w(px(SIDEBAR_WIDTH))
        .h_full()
        .min_h_0()
        .overflow_hidden()
        .flex_shrink_0()
        .bg(palette.sidebar)
        .border_r_1()
        .border_color(palette.border)
        .flex()
        .flex_col()
        // Top padding clears macOS traffic lights cleanly
        .pt(if cfg!(target_os = "macos") {
            px(38.)
        } else {
            px(12.)
        })
        // Brand row + New Folder / New Page buttons
        .child(
            div()
                .px_3p5()
                .pb_2p5()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(div().w(px(8.)).h(px(8.)).rounded_full().bg(palette.accent))
                        .child(
                            div()
                                .text_sm()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(palette.ink)
                                .child("Typespace"),
                        ),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap_1()
                        .child(
                            icon_button("btn-new-folder", Icon::FolderPlus, palette)
                                .size(px(24.))
                                .tooltip("New folder")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.create_folder(cx);
                                })),
                        )
                        .child(
                            icon_button("btn-new-page", Icon::Plus, palette)
                                .size(px(24.))
                                .tooltip("New page (⌘N)")
                                .on_click(cx.listener(|this, _, window, cx| {
                                    this.create_page(None, String::new(), window, cx);
                                })),
                        ),
                ),
        )
        // Search ⌘K trigger
        .child(
            div().px_2p5().pb_3().child(
                button("sidebar-search-btn", ButtonVariant::Subtle, palette)
                    .full_width()
                    .px(px(10.))
                    .py(px(6.))
                    .rounded(px(RADIUS_MD))
                    .justify_between()
                    .font_weight(FontWeight::NORMAL)
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.open_search_palette(window, cx);
                    }))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_1p5()
                            .child(icon(Icon::Search, px(13.), palette.ink_muted))
                            .child(
                                div()
                                    .text_xs()
                                    .text_color(palette.ink_muted)
                                    .child("Search"),
                            ),
                    )
                    .child(
                        div()
                            .text_xs()
                            .font_family(palette.mono_font())
                            .text_color(palette.ink_muted)
                            .child("⌘K"),
                    ),
            ),
        )
        // Scrollable folder/page tree
        .child(tree)
        // Footer theme toggle
        .child(
            div()
                .px_2p5()
                .py_2()
                .border_t_1()
                .border_color(palette.border)
                .child(
                    button("btn-theme-toggle", ButtonVariant::Ghost, palette)
                        .full_width()
                        .py(px(6.))
                        .rounded(px(RADIUS_MD))
                        .gap(px(8.))
                        .font_weight(FontWeight::NORMAL)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.toggle_theme(cx);
                        }))
                        .child(icon(theme_icon, px(13.), palette.ink_2))
                        .child(theme_label),
                ),
        )
}

fn page_drop_zone(
    page_id: SharedString,
    position: DropPosition,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let prefix = match position {
        DropPosition::Before => "page-drop-before",
        DropPosition::After => "page-drop-after",
    };
    let guard_id = page_id.clone();
    let drop_id = page_id.clone();
    let base = div()
        .id(SharedString::from(format!("{prefix}-{page_id}")))
        .flex_1()
        .w_full()
        .border_color(gpui::transparent_black())
        .drag_over::<DraggedPage>(move |style, drag, _, _| {
            if drag.page_id == guard_id {
                style
            } else {
                style.border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(move |this, drag: &DraggedPage, _, cx| {
            this.reorder_page(drag.page_id.as_ref(), drop_id.as_ref(), position, cx);
        }));
    match position {
        DropPosition::Before => base.border_t_2(),
        DropPosition::After => base.border_b_2(),
    }
}

fn render_page_row(
    shell: &AppShell,
    page: &Page,
    indented: bool,
    is_dragging: bool,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> AnyElement {
    let page_id: SharedString = page.id.clone().into();
    let select_id = page_id.clone();
    let menu_id = page_id.clone();
    let drag_id = page_id.clone();
    let drag_folder_id: Option<SharedString> = page.folder_id.clone().map(Into::into);
    let is_active = shell.data.active_page_id == page.id;
    let is_menu_open = matches!(&shell.open_menu, Some(OpenMenu::Page(id)) if id == &page.id);
    let rename_input = shell
        .rename
        .as_ref()
        .filter(|r| r.page_id == page.id)
        .map(|r| &r.input);
    let display_title: SharedString = page.display_title().to_owned().into();
    let drag_title = display_title.clone();

    let mut row = div()
        .id(SharedString::from(format!("page-row-{page_id}")))
        .relative()
        .w_full()
        .pl(if indented { px(20.) } else { px(10.) })
        .pr_1p5()
        .py_1p5()
        .rounded(px(RADIUS_MD))
        .cursor_pointer()
        .flex()
        .items_center()
        .justify_between()
        .gap_1()
        .when(is_active, |el| {
            el.bg(palette.elevated)
                .border_1()
                .border_color(palette.border)
        })
        .when(!is_active, |el| {
            el.border_1()
                .border_color(gpui::transparent_black())
                .hover(move |s| s.bg(palette.subtle_hover))
        })
        .when(rename_input.is_none(), |el| {
            el.on_drag(
                DraggedPage {
                    page_id: drag_id,
                    folder_id: drag_folder_id,
                    title: drag_title,
                },
                move |drag, _, _, cx| {
                    let title = drag.title.clone();
                    cx.new(|_| PageDragGhost { title, palette })
                },
            )
        })
        .on_click(cx.listener(move |this, _, window, cx| {
            this.select_page(select_id.as_ref(), window, cx);
        }))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_2()
                .child(icon(
                    Icon::File,
                    px(13.),
                    if is_active {
                        palette.ink_2
                    } else {
                        palette.ink_muted
                    },
                ))
                .child(if let Some(rename_input) = rename_input {
                    div()
                        .flex_1()
                        .min_w_0()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .child(rename_input.clone())
                        .into_any_element()
                } else {
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_sm()
                        .font_weight(if is_active {
                            FontWeight::MEDIUM
                        } else {
                            FontWeight::NORMAL
                        })
                        .text_color(if is_active {
                            palette.ink
                        } else {
                            palette.ink_2
                        })
                        .truncate()
                        .child(display_title)
                        .into_any_element()
                }),
        )
        .child(
            icon_button(
                SharedString::from(format!("page-menu-btn-{page_id}")),
                Icon::More,
                palette,
            )
            .size(px(22.))
            .icon_size(px(13.))
            .muted(true)
            .active(is_menu_open)
            .tooltip("Page actions")
            .stop_propagation()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.toggle_page_menu(menu_id.as_ref(), cx);
            })),
        );

    if is_dragging {
        row = row.child(
            div()
                .absolute()
                .inset_0()
                .flex()
                .flex_col()
                .child(page_drop_zone(
                    page_id.clone(),
                    DropPosition::Before,
                    palette,
                    cx,
                ))
                .child(page_drop_zone(page_id, DropPosition::After, palette, cx)),
        );
    }

    let mut container = div().w_full().flex_shrink_0().flex().flex_col().child(row);

    if is_menu_open {
        container = container.child(render_page_action_menu(shell, page, palette, cx));
    }

    container.into_any_element()
}

fn render_page_action_menu(
    shell: &AppShell,
    page: &Page,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let page_id: SharedString = page.id.clone().into();
    let id_rename = page_id.clone();
    let id_copy = page_id.clone();
    let id_dup = page_id.clone();
    let id_del = page_id.clone();
    let id_root = page_id.clone();
    let current_folder = page.folder_id.as_deref();

    let mut menu = popover(SharedString::from(format!("page-menu-pop-{page_id}")), palette)
        .mx(px(4.))
        .mt(px(4.))
        .mb(px(6.))
        .child(
            menu_row("mi-Rename", "Rename", palette)
                .icon(Icon::Edit)
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.start_rename_page(id_rename.as_ref(), window, cx);
                })),
        )
        .child(
            menu_row("mi-Copy Markdown", "Copy Markdown", palette)
                .icon(Icon::Copy)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.copy_page_markdown(id_copy.as_ref(), cx);
                })),
        )
        .child(
            menu_row("mi-Duplicate", "Duplicate", palette)
                .icon(Icon::Duplicate)
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.duplicate_page(id_dup.as_ref(), window, cx);
                })),
        )
        .child(menu_divider(palette))
        .child(menu_section_label("MOVE TO", palette))
        .child(
            menu_row("mi-No folder", "No folder", palette)
                .tone(if current_folder.is_none() {
                    MenuRowTone::Default
                } else {
                    MenuRowTone::Secondary
                })
                .checked(current_folder.is_none())
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.move_page_to_folder(id_root.as_ref(), None, cx);
                })),
        );

    for folder in &shell.data.folders {
        let is_current = current_folder == Some(folder.id.as_str());
        let pid = page_id.clone();
        let fid: SharedString = folder.id.clone().into();
        menu = menu.child(
            menu_row(
                SharedString::from(format!("mi-folder-{fid}")),
                folder.name.clone(),
                palette,
            )
            .icon(Icon::Folder)
            .tone(if is_current {
                MenuRowTone::Default
            } else {
                MenuRowTone::Secondary
            })
            .checked(is_current)
            .on_click(cx.listener(move |this, _, _, cx| {
                this.move_page_to_folder(pid.as_ref(), Some(fid.to_string()), cx);
            })),
        );
    }

    menu.child(menu_divider(palette)).child(
        menu_row("mi-Delete", "Delete", palette)
            .icon(Icon::Trash)
            .tone(MenuRowTone::Danger)
            .on_click(cx.listener(move |this, _, window, cx| {
                this.delete_page(id_del.as_ref(), window, cx);
            })),
    )
}
