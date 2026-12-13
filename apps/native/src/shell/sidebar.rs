use gpui::{prelude::*, *};

use crate::shell::{AppShell, OpenMenu, RenameTarget};
use crate::workspace::{DropPosition, Folder, Page, SidebarTreeEntry, WorkspaceView};
use typespace_ui::theme_tokens::{RADIUS_MD, SIDEBAR_WIDTH};
use typespace_ui::{
    ButtonVariant, Icon, MenuRowTone, ThemeMode, ThemePalette, button, icon, icon_button,
    menu_divider, menu_row, menu_section_label, popover,
};

/// Payload carried by GPUI drag-and-drop when dragging a page row or card.
#[derive(Clone, Debug)]
pub(crate) struct DraggedPage {
    pub page_id: SharedString,
    pub folder_id: Option<SharedString>,
    pub title: SharedString,
}

/// Payload carried by GPUI drag-and-drop when dragging a folder row or card.
#[derive(Clone, Debug)]
pub(crate) struct DraggedFolder {
    pub folder_id: SharedString,
    pub parent_id: Option<SharedString>,
    pub name: SharedString,
    /// Self ID plus all descendant folder IDs so `drag_over` never highlights invalid cycle drops.
    pub blocked_targets: Vec<SharedString>,
}

pub(crate) fn build_dragged_folder(shell: &AppShell, folder: &Folder) -> DraggedFolder {
    let mut blocked_targets: Vec<SharedString> = shell
        .data
        .descendant_folder_ids(&folder.id)
        .into_iter()
        .map(Into::into)
        .collect();
    blocked_targets.push(folder.id.clone().into());
    DraggedFolder {
        folder_id: folder.id.clone().into(),
        parent_id: folder.parent_id.clone().map(Into::into),
        name: folder.name.clone().into(),
        blocked_targets,
    }
}

pub(crate) struct PageDragGhost {
    pub title: SharedString,
    pub palette: ThemePalette,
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

pub(crate) struct FolderDragGhost {
    pub name: SharedString,
    pub palette: ThemePalette,
}

impl Render for FolderDragGhost {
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
            .child(icon(Icon::Folder, px(13.), self.palette.accent))
            .child(div().flex_1().min_w_0().truncate().child(self.name.clone()))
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

    // Top-level clickable Workspace root row (opens root Directory View & accepts root drops)
    tree = tree.child(render_workspace_root_row(shell, palette, cx));

    let entries = shell.data.flatten_sidebar_tree();
    let has_any_folders = entries
        .iter()
        .any(|entry| matches!(entry, SidebarTreeEntry::Folder { .. }));
    let mut inserted_root_divider = false;

    for entry in entries {
        match entry {
            SidebarTreeEntry::Folder {
                folder,
                depth,
                has_children,
            } => {
                tree = tree.child(render_folder_row(
                    shell,
                    folder,
                    depth,
                    has_children,
                    palette,
                    cx,
                ));
            }
            SidebarTreeEntry::File { page, depth } => {
                if depth == 0 && has_any_folders && !inserted_root_divider {
                    inserted_root_divider = true;
                    tree = tree.child(
                        div()
                            .id("sidebar-root-divider")
                            .flex_shrink_0()
                            .my_1p5()
                            .mx_1()
                            .h(px(1.))
                            .bg(palette.border),
                    );
                }
                tree = tree.child(render_page_row(
                    shell,
                    page,
                    depth,
                    is_dragging,
                    palette,
                    cx,
                ));
            }
        }
    }

    let last_root_page_id: Option<String> = shell
        .data
        .pages
        .iter()
        .rev()
        .find(|p| p.folder_id.is_none())
        .map(|p| p.id.clone());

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
        }))
        .drag_over::<DraggedFolder>(move |style, drag, _, _| {
            if drag.parent_id.is_none() {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(|this, drag: &DraggedFolder, _, cx| {
            this.move_folder_to(drag.folder_id.as_ref(), None, cx);
        }));

    tree = tree.child(root_drop_zone);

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
        // Scrollable recursive filesystem tree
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

fn render_workspace_root_row(
    shell: &AppShell,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let is_active = shell.data.active_view == WorkspaceView::Directory { folder_id: None };

    div()
        .id("sidebar-workspace-root")
        .flex_shrink_0()
        .w_full()
        .mb_1()
        .px_2()
        .py_1p5()
        .rounded(px(RADIUS_MD))
        .cursor_pointer()
        .flex()
        .items_center()
        .gap_2()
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
        .drag_over::<DraggedPage>(move |style, drag, _, _| {
            if drag.folder_id.is_none() {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(|this, drag: &DraggedPage, _, cx| {
            this.move_page_to_folder(drag.page_id.as_ref(), None, cx);
        }))
        .drag_over::<DraggedFolder>(move |style, drag, _, _| {
            if drag.parent_id.is_none() {
                style
            } else {
                style.bg(palette.accent_soft).border_color(palette.accent)
            }
        })
        .on_drop(cx.listener(|this, drag: &DraggedFolder, _, cx| {
            this.move_folder_to(drag.folder_id.as_ref(), None, cx);
        }))
        .on_click(cx.listener(|this, _, _, cx| {
            this.select_directory(None, cx);
        }))
        .child(icon(
            Icon::FolderOpen,
            px(13.),
            if is_active {
                palette.ink_2
            } else {
                palette.ink_muted
            },
        ))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_xs()
                .font_weight(if is_active {
                    FontWeight::SEMIBOLD
                } else {
                    FontWeight::MEDIUM
                })
                .text_color(if is_active {
                    palette.ink
                } else {
                    palette.ink_2
                })
                .truncate()
                .child("Workspace"),
        )
}

fn render_depth_guides(depth: usize, palette: ThemePalette) -> impl IntoElement {
    let mut guides = div().flex().items_stretch().flex_shrink_0();
    for _ in 0..depth {
        guides = guides.child(
            div()
                .w(px(14.))
                .flex_shrink_0()
                .flex()
                .justify_center()
                .child(div().w(px(1.)).bg(palette.border)),
        );
    }
    guides
}

fn render_folder_row(
    shell: &AppShell,
    folder: &Folder,
    depth: usize,
    has_children: bool,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> AnyElement {
    let folder_id: SharedString = folder.id.clone().into();
    let fid_toggle = folder_id.clone();
    let fid_select = folder_id.clone();
    let fid_menu = folder_id.clone();
    let fid_page_guard = folder_id.clone();
    let fid_page_drop = folder_id.clone();
    let fid_folder_guard = folder_id.clone();
    let fid_folder_drop = folder_id.clone();

    let is_open = folder.is_open;
    let is_active = matches!(
        &shell.data.active_view,
        WorkspaceView::Directory { folder_id: Some(active_fid) } if active_fid == &folder.id
    );
    let is_menu_open = matches!(&shell.open_menu, Some(OpenMenu::Folder(id)) if id == &folder.id);
    let rename_input = shell
        .rename
        .as_ref()
        .filter(|r| matches!(&r.target, RenameTarget::Folder(id) if id == &folder.id))
        .map(|r| &r.input);

    let chevron = if is_open {
        Icon::ChevronDown
    } else {
        Icon::ChevronRight
    };
    let folder_icon = if is_open {
        Icon::FolderOpen
    } else {
        Icon::Folder
    };
    let dragged_folder = build_dragged_folder(shell, folder);

    let row = div()
        .id(SharedString::from(format!("folder-row-{folder_id}")))
        .flex_1()
        .min_w_0()
        .px_1p5()
        .py_1()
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
            el.on_drag(dragged_folder, move |drag, _, _, cx| {
                let name = drag.name.clone();
                cx.new(|_| FolderDragGhost { name, palette })
            })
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
        // Clicking the folder row/name opens that folder's Directory View.
        .on_click(cx.listener(move |this, _, _, cx| {
            this.select_directory(Some(fid_select.to_string()), cx);
        }))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap_1()
                // Clicking ONLY the chevron toggles expand/collapse without switching active_view.
                .child(
                    div()
                        .opacity(if has_children { 1.0 } else { 0.45 })
                        .child(
                            icon_button(
                                SharedString::from(format!("folder-chevron-{folder_id}")),
                                chevron,
                                palette,
                            )
                            .size(px(18.))
                            .icon_size(px(11.))
                            .muted(true)
                            .hover_bg(palette.subtle)
                            .stop_propagation()
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.toggle_folder(fid_toggle.as_ref(), cx);
                            })),
                        ),
                )
                .child(icon(
                    folder_icon,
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
                        .pl_0p5()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                        .child(rename_input.clone())
                        .into_any_element()
                } else {
                    div()
                        .flex_1()
                        .min_w_0()
                        .pl_0p5()
                        .text_xs()
                        .font_weight(if is_active {
                            FontWeight::SEMIBOLD
                        } else {
                            FontWeight::MEDIUM
                        })
                        .text_color(if is_active {
                            palette.ink
                        } else {
                            palette.ink_2
                        })
                        .truncate()
                        .child(folder.name.clone())
                        .into_any_element()
                }),
        )
        .child(
            icon_button(
                SharedString::from(format!("folder-menu-btn-{folder_id}")),
                Icon::More,
                palette,
            )
            .size(px(20.))
            .icon_size(px(12.))
            .muted(true)
            .active(is_menu_open)
            .hover_bg(palette.subtle)
            .tooltip("Folder actions")
            .stop_propagation()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.toggle_folder_menu(fid_menu.as_ref(), cx);
            })),
        );

    let line = div()
        .w_full()
        .flex()
        .items_stretch()
        .when(depth > 0, |el| el.child(render_depth_guides(depth, palette)))
        .child(row);

    let mut container = div().w_full().flex_shrink_0().flex().flex_col().child(line);

    if is_menu_open {
        container = container.child(render_folder_action_menu(shell, folder, palette, cx));
    }

    container.into_any_element()
}

fn render_folder_action_menu(
    shell: &AppShell,
    folder: &Folder,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> impl IntoElement {
    let folder_id: SharedString = folder.id.clone().into();
    let id_new_note = folder_id.clone();
    let id_new_sub = folder_id.clone();
    let id_rename = folder_id.clone();
    let id_root = folder_id.clone();
    let id_del = folder_id.clone();
    let current_parent = folder.parent_id.as_deref();

    let mut menu = popover(
        SharedString::from(format!("folder-menu-pop-{folder_id}")),
        palette,
    )
    .mx(px(4.))
    .mt(px(4.))
    .mb(px(6.))
    .child(
        menu_row(
            SharedString::from(format!("fmi-{folder_id}-new-note")),
            "New note",
            palette,
        )
        .icon(Icon::Plus)
        .on_click(cx.listener(move |this, _, window, cx| {
            this.create_page(Some(id_new_note.to_string()), String::new(), window, cx);
        })),
    )
    .child(
        menu_row(
            SharedString::from(format!("fmi-{folder_id}-new-sub")),
            "New subfolder",
            palette,
        )
        .icon(Icon::FolderPlus)
        .on_click(cx.listener(move |this, _, _, cx| {
            this.create_folder_in(Some(id_new_sub.to_string()), cx);
        })),
    )
    .child(
        menu_row(
            SharedString::from(format!("fmi-{folder_id}-rename")),
            "Rename",
            palette,
        )
        .icon(Icon::Edit)
        .on_click(cx.listener(move |this, _, window, cx| {
            this.start_rename_folder(id_rename.as_ref(), window, cx);
        })),
    )
    .child(menu_divider(palette))
    .child(menu_section_label("MOVE TO", palette))
    .child(
        menu_row(
            SharedString::from(format!("fmi-{folder_id}-root")),
            "Workspace (Root)",
            palette,
        )
        .icon(Icon::FolderOpen)
        .tone(if current_parent.is_none() {
            MenuRowTone::Default
        } else {
            MenuRowTone::Secondary
        })
        .checked(current_parent.is_none())
        .on_click(cx.listener(move |this, _, _, cx| {
            this.move_folder_to(id_root.as_ref(), None, cx);
        })),
    );

    for candidate in &shell.data.folders {
        if !shell
            .data
            .can_move_folder_into(&folder.id, Some(&candidate.id))
        {
            continue;
        }
        let is_current = current_parent == Some(candidate.id.as_str());
        let src_id = folder_id.clone();
        let target_id: SharedString = candidate.id.clone().into();
        let label = shell
            .data
            .folder_path_label(Some(&candidate.id))
            .unwrap_or_else(|| candidate.name.clone());
        menu = menu.child(
            menu_row(
                SharedString::from(format!("fmi-{folder_id}-move-{target_id}")),
                label,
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
                this.move_folder_to(src_id.as_ref(), Some(target_id.to_string()), cx);
            })),
        );
    }

    menu.child(menu_divider(palette)).child(
        menu_row(
            SharedString::from(format!("fmi-{folder_id}-delete")),
            "Delete",
            palette,
        )
        .icon(Icon::Trash)
        .tone(MenuRowTone::Danger)
        .on_click(cx.listener(move |this, _, _, cx| {
            this.delete_folder(id_del.as_ref(), cx);
        })),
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
    depth: usize,
    is_dragging: bool,
    palette: ThemePalette,
    cx: &mut Context<AppShell>,
) -> AnyElement {
    let page_id: SharedString = page.id.clone().into();
    let select_id = page_id.clone();
    let menu_id = page_id.clone();
    let drag_id = page_id.clone();
    let drag_folder_id: Option<SharedString> = page.folder_id.clone().map(Into::into);
    let is_active = matches!(
        &shell.data.active_view,
        WorkspaceView::File { page_id: active_pid } if active_pid == &page.id
    );
    let is_menu_open = matches!(&shell.open_menu, Some(OpenMenu::Page(id)) if id == &page.id);
    let rename_input = shell
        .rename
        .as_ref()
        .filter(|r| matches!(&r.target, RenameTarget::Page(id) if id == &page.id))
        .map(|r| &r.input);
    let display_title: SharedString = page.display_title().to_owned().into();
    let drag_title = display_title.clone();
    let file_icon = page.kind.descriptor().icon;

    let mut row = div()
        .id(SharedString::from(format!("page-row-{page_id}")))
        .relative()
        .flex_1()
        .min_w_0()
        .pl_2()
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
                    file_icon,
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
                cx.stop_propagation();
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

    let line = div()
        .w_full()
        .flex()
        .items_stretch()
        .when(depth > 0, |el| el.child(render_depth_guides(depth, palette)))
        .child(row);

    let mut container = div().w_full().flex_shrink_0().flex().flex_col().child(line);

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

    let mut menu = popover(
        SharedString::from(format!("page-menu-pop-{page_id}")),
        palette,
    )
    .mx(px(4.))
    .mt(px(4.))
    .mb(px(6.))
    .child(
        menu_row(
            SharedString::from(format!("pmi-{page_id}-rename")),
            "Rename",
            palette,
        )
        .icon(Icon::Edit)
        .on_click(cx.listener(move |this, _, window, cx| {
            this.start_rename_page(id_rename.as_ref(), window, cx);
        })),
    );

    if page.kind.descriptor().supports_markdown_export {
        menu = menu.child(
            menu_row(
                SharedString::from(format!("pmi-{page_id}-copy-md")),
                "Copy Markdown",
                palette,
            )
            .icon(Icon::Copy)
            .on_click(cx.listener(move |this, _, _, cx| {
                this.copy_page_markdown(id_copy.as_ref(), cx);
            })),
        );
    }

    menu = menu
        .child(
            menu_row(
                SharedString::from(format!("pmi-{page_id}-duplicate")),
                "Duplicate",
                palette,
            )
            .icon(Icon::Duplicate)
            .on_click(cx.listener(move |this, _, window, cx| {
                this.duplicate_page(id_dup.as_ref(), window, cx);
            })),
        )
        .child(menu_divider(palette))
        .child(menu_section_label("MOVE TO", palette))
        .child(
            menu_row(
                SharedString::from(format!("pmi-{page_id}-root")),
                "Workspace (Root)",
                palette,
            )
            .icon(Icon::FolderOpen)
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
        let label = shell
            .data
            .folder_path_label(Some(&folder.id))
            .unwrap_or_else(|| folder.name.clone());
        menu = menu.child(
            menu_row(
                SharedString::from(format!("pmi-{page_id}-folder-{fid}")),
                label,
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
        menu_row(
            SharedString::from(format!("pmi-{page_id}-delete")),
            "Delete",
            palette,
        )
        .icon(Icon::Trash)
        .tone(MenuRowTone::Danger)
        .on_click(cx.listener(move |this, _, window, cx| {
            this.delete_page(id_del.as_ref(), window, cx);
        })),
    )
}
