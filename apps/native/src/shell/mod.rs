mod directory_view;
mod header;
mod search_palette;
mod sidebar;

use std::sync::Arc;
use std::time::Duration;

use gpui::{prelude::*, *};
use serde_json::Value;

use crate::config::SyncConfig;
use crate::editor::{EditorEvent, ProseEditor};
use crate::schema::{doc_to_markdown, empty_doc};
use crate::shell::search_palette::{PaletteRow, build_palette_rows};
use crate::sync::events::{
    EventSubscription, SseConnectionState, SyncEvent, spawn_sse_subscription,
};
use crate::sync::media::MediaClient;
use crate::sync::{SyncSaveOutcome, VersionConflict, WorkspaceSync, create_workspace_sync};
use typespace_ui::theme_tokens::{MOTION_SIDEBAR_MS, RADIUS_XL, SIDEBAR_WIDTH};
use typespace_ui::{
    ButtonVariant, TextInput, TextInputEvent, ThemePalette, button, floating_pill,
};
use crate::workspace::{
    DirectoryLayout, DropPosition, FileKind, Page, WorkspaceData, WorkspaceView, media_cache_dir,
    now_millis,
};

actions!(
    typespace,
    [
        ToggleSidebar,
        OpenSearch,
        NewPage,
        ToggleTheme,
        ResetWorkspace,
        Quit
    ]
);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenMenu {
    Page(String),
    Folder(String),
}

#[derive(Clone, Debug)]
pub enum SaveVisual {
    Idle,
    SavedFlash(u64),
    SyncedFlash(u64),
    Offline,
    Error(String),
}

#[derive(Clone, Debug)]
pub enum Toast {
    UndoDelete {
        page: Page,
        index: usize,
    },
    Notice(String),
}

pub struct SearchPaletteState {
    pub input: Entity<TextInput>,
    pub active_index: usize,
    _sub: Subscription,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RenameTarget {
    Page(String),
    Folder(String),
}

pub struct RenameState {
    pub target: RenameTarget,
    pub input: Entity<TextInput>,
    _sub: Subscription,
}

pub struct AppShell {
    pub data: WorkspaceData,
    pub editor: Entity<ProseEditor>,
    pub title_input: Entity<TextInput>,
    pub search: Option<SearchPaletteState>,
    pub rename: Option<RenameState>,
    pub open_menu: Option<OpenMenu>,
    pub save_visual: SaveVisual,
    pub connection_state: Option<SseConnectionState>,
    pub conflict: Option<VersionConflict>,
    pub toast: Option<Toast>,
    sync: Arc<dyn WorkspaceSync>,
    canvas_scroll: ScrollHandle,
    save_seq: u64,
    toast_seq: u64,
    sidebar_anim_seq: u64,
    pending_remote_reload: bool,
    save_task: Option<Task<()>>,
    remote_reload_task: Option<Task<()>>,
    flash_clear_task: Option<Task<()>>,
    toast_clear_task: Option<Task<()>>,
    _init_load_task: Option<Task<()>>,
    _sse_sub: Option<EventSubscription>,
    _sse_task: Option<Task<()>>,
    focus: FocusHandle,
    _subscriptions: Vec<Subscription>,
}

impl Focusable for AppShell {
    fn focus_handle(&self, _cx: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl AppShell {
    pub fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let config = SyncConfig::load();
        let sync = create_workspace_sync(&config);
        let media_client = Arc::new(MediaClient::new(
            config.clone(),
            sync.client_id().map(str::to_owned),
            media_cache_dir(),
        ));

        let mut data = WorkspaceData::load_or_seed();
        data.workspace_id = config.workspace_id.clone();
        let palette = data.theme.palette();
        let (initial_title, initial_doc) = data
            .active_page()
            .map(|p| (p.title.clone(), p.doc.clone()))
            .unwrap_or_else(|| (String::new(), empty_doc()));
        let active_page_id = data.active_page().map(|p| p.id.clone());

        let title_input = cx.new(|cx| {
            TextInput::new(
                "page-title-input",
                "Untitled",
                initial_title,
                px(32.),
                FontWeight::BOLD,
                palette,
                cx,
            )
        });

        let editor = cx.new(|cx| {
            ProseEditor::new(
                &initial_doc,
                palette,
                Some(media_client),
                active_page_id,
                cx,
            )
        });

        let mut subs = Vec::new();
        subs.push(
            cx.subscribe_in(&title_input, window, |this, _, event, window, cx| {
                match event {
                    TextInputEvent::Changed(next_title) => {
                        if let Some(page) = this.data.active_page_mut() {
                            page.title = next_title.clone();
                            page.updated_at = now_millis();
                        }
                        this.schedule_debounced_save(cx);
                        cx.notify();
                    }
                    TextInputEvent::Submit | TextInputEvent::ArrowDown => {
                        this.editor.update(cx, |ed, cx| ed.focus_start(window, cx));
                    }
                    _ => {}
                }
            }),
        );

        subs.push(
            cx.subscribe_in(&editor, window, |this, _, event, window, cx| match event {
                EditorEvent::DocChanged(doc_json) => {
                    this.on_editor_doc_changed(doc_json.clone(), cx);
                }
                EditorEvent::FocusTitleRequested => {
                    let handle = this.title_input.read(cx).focus_handle(cx);
                    window.focus(&handle, cx);
                }
            }),
        );

        if matches!(data.active_view, WorkspaceView::File { .. }) {
            let editor_focus = editor.read(cx).focus_handle(cx);
            window.focus(&editor_focus, cx);
        }

        let (connection_state, init_load_task, sse_sub, sse_task) =
            Self::spawn_remote_sync(&sync, config, cx);

        Self {
            data,
            editor,
            title_input,
            search: None,
            rename: None,
            open_menu: None,
            save_visual: SaveVisual::Idle,
            connection_state,
            conflict: None,
            toast: None,
            sync,
            canvas_scroll: ScrollHandle::new(),
            save_seq: 0,
            toast_seq: 0,
            sidebar_anim_seq: 0,
            pending_remote_reload: false,
            save_task: None,
            remote_reload_task: None,
            flash_clear_task: None,
            toast_clear_task: None,
            _init_load_task: init_load_task,
            _sse_sub: sse_sub,
            _sse_task: sse_task,
            focus: cx.focus_handle(),
            _subscriptions: subs,
        }
    }

    fn spawn_remote_sync(
        sync: &Arc<dyn WorkspaceSync>,
        config: SyncConfig,
        cx: &mut Context<Self>,
    ) -> (
        Option<SseConnectionState>,
        Option<Task<()>>,
        Option<EventSubscription>,
        Option<Task<()>>,
    ) {
        if !sync.is_remote() {
            return (None, None, None, None);
        }
        let sync_for_load = Arc::clone(sync);
        let bg = cx.background_executor().clone();
        let load_task = cx.spawn(async move |this, cx| {
            let loaded = bg.spawn(async move { sync_for_load.load() }).await;
            if let Ok(result) = loaded
                && result.from_remote
            {
                let _ = this.update(cx, |shell, cx| {
                    if shell.save_seq == 0 && shell.save_task.is_none() {
                        shell.apply_remote_workspace(result.data, cx);
                    }
                });
            }
        });

        let client_id = sync.client_id().unwrap_or("native").to_owned();
        let (sub, rx) = spawn_sse_subscription(config, client_id);
        let stream_task = cx.spawn(async move |this, cx| {
            while let Some(event) = rx.recv().await {
                let res = this.update(cx, |shell, cx| {
                    shell.handle_sync_event(event, cx);
                });
                if res.is_err() {
                    break;
                }
            }
        });

        (
            Some(SseConnectionState::Connecting),
            Some(load_task),
            Some(sub),
            Some(stream_task),
        )
    }

    pub fn palette(&self) -> ThemePalette {
        self.data.theme.palette()
    }

    fn focus_editor(&self, window: &mut Window, cx: &mut Context<Self>) {
        let handle = self.editor.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
    }

    fn load_page_into_views(&mut self, page: &Page, cx: &mut Context<Self>) {
        self.canvas_scroll.set_offset(point(px(0.), px(0.)));
        self.title_input
            .update(cx, |t, cx| t.set_text(page.title.clone(), cx));
        self.editor.update(cx, |ed, cx| {
            ed.set_active_page_id(Some(page.id.clone()));
            ed.load_doc(&page.doc, cx);
        });
    }

    fn apply_remote_workspace(&mut self, mut remote: WorkspaceData, cx: &mut Context<Self>) {
        remote.theme = self.data.theme;
        remote.sidebar_open = self.data.sidebar_open;
        remote.directory_layout = self.data.directory_layout;
        if remote.pages.iter().any(|p| p.id == self.data.active_page_id) {
            remote.active_page_id = self.data.active_page_id.clone();
        } else if let Some(first) = remote.pages.first() {
            remote.active_page_id = first.id.clone();
        }
        remote.active_view = match &self.data.active_view {
            WorkspaceView::Directory { folder_id: None } => {
                WorkspaceView::Directory { folder_id: None }
            }
            WorkspaceView::Directory {
                folder_id: Some(fid),
            } => {
                if remote.folders.iter().any(|f| f.id == *fid) {
                    WorkspaceView::Directory {
                        folder_id: Some(fid.clone()),
                    }
                } else {
                    WorkspaceView::Directory { folder_id: None }
                }
            }
            WorkspaceView::File { page_id } => {
                let target_id = if remote.pages.iter().any(|p| p.id == *page_id) {
                    page_id.clone()
                } else {
                    remote.active_page_id.clone()
                };
                WorkspaceView::File { page_id: target_id }
            }
        };

        let prev_active = self.data.active_page().cloned();
        let next_active = remote.active_page().cloned();
        let active_changed = match (prev_active, &next_active) {
            (Some(prev), Some(next)) => {
                prev.id != next.id || prev.title != next.title || prev.doc != next.doc
            }
            (None, Some(_)) => true,
            _ => false,
        };

        self.data = remote;
        if active_changed && let Some(page) = next_active {
            self.load_page_into_views(&page, cx);
        }
        cx.notify();
    }

    fn handle_sync_event(&mut self, event: SyncEvent, cx: &mut Context<Self>) {
        match event {
            SyncEvent::StateChanged(state) => {
                let was_disconnected = matches!(
                    self.connection_state,
                    Some(SseConnectionState::Reconnecting | SseConnectionState::Disconnected)
                );
                self.connection_state = Some(state);
                if state == SseConnectionState::Connected {
                    if matches!(self.save_visual, SaveVisual::Offline) {
                        self.save_visual = SaveVisual::Idle;
                    }
                    if was_disconnected {
                        if self.save_task.is_some() {
                            self.pending_remote_reload = true;
                        } else {
                            self.reload_from_remote(cx);
                        }
                    }
                }
                cx.notify();
            }
            SyncEvent::RemoteChange(_) => {
                if self.save_task.is_some() {
                    // Defer remote refresh until active debounced edit/save finishes.
                    self.pending_remote_reload = true;
                } else {
                    self.reload_from_remote(cx);
                }
            }
        }
    }

    pub fn reload_from_remote(&mut self, cx: &mut Context<Self>) {
        if !self.sync.is_remote() {
            return;
        }
        let sync = Arc::clone(&self.sync);
        let bg = cx.background_executor().clone();
        self.remote_reload_task = Some(cx.spawn(async move |this, cx| {
            let reloaded = bg.spawn(async move { sync.force_reload() }).await;
            let _ = this.update(cx, |shell, cx| {
                shell.remote_reload_task = None;
                if let Ok(Some(remote_data)) = reloaded {
                    if shell.save_task.is_some() {
                        shell.pending_remote_reload = true;
                    } else {
                        shell.apply_remote_workspace(remote_data, cx);
                    }
                }
            });
        }));
    }

    pub fn resolve_conflict_use_server(&mut self, cx: &mut Context<Self>) {
        let Some(conflict) = self.conflict.take() else {
            return;
        };
        if let Some(page) = self
            .data
            .pages
            .iter_mut()
            .find(|p| p.id == conflict.page_id)
        {
            page.doc = conflict.server_doc;
            page.draft_version = conflict.server_version;
            page.updated_at = now_millis();
        }
        if self.data.active_page_id == conflict.page_id
            && let Some(active) = self.data.active_page().cloned()
        {
            self.load_page_into_views(&active, cx);
        }
        self.save_visual = SaveVisual::Idle;
        self.reload_from_remote(cx);
        self.show_toast(Toast::Notice("Reloaded latest version".into()), 2200, cx);
    }

    fn on_editor_doc_changed(&mut self, doc: Value, cx: &mut Context<Self>) {
        if let Some(page) = self.data.active_page_mut() {
            page.doc = doc;
            page.updated_at = now_millis();
        }
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    fn schedule_debounced_save(&mut self, cx: &mut Context<Self>) {
        self.save_task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(600))
                .await;
            let _ = this.update(cx, |shell, cx| {
                shell.persist_now(cx);
            });
        }));
    }

    fn persist_now(&mut self, cx: &mut Context<Self>) {
        self.save_seq += 1;
        let seq = self.save_seq;
        let snapshot = self.data.clone();
        let active_page_id = self.data.active_page_id.clone();
        let sync = Arc::clone(&self.sync);
        let bg = cx.background_executor().clone();

        // Offload disk/HTTP persistence to GPUI's background pool
        // so persistence never stalls the foreground 120 FPS UI thread.
        self.save_task = Some(cx.spawn(async move |this, cx| {
            let result = bg
                .spawn(async move { sync.save(&snapshot, &active_page_id) })
                .await;
            let _ = this.update(cx, |shell, cx| {
                if shell.save_seq != seq {
                    return;
                }
                shell.save_task = None;
                match result {
                    Ok(SyncSaveOutcome::LocalSaved) => {
                        shell.start_save_flash(SaveVisual::SavedFlash(seq), seq, cx);
                    }
                    Ok(SyncSaveOutcome::Synced {
                        page_id,
                        draft_version,
                        updated_versions,
                    }) => {
                        if let Some(page) = shell.data.pages.iter_mut().find(|p| p.id == page_id) {
                            page.draft_version = draft_version;
                        }
                        for entry in updated_versions {
                            if let Some(page) =
                                shell.data.pages.iter_mut().find(|p| p.id == entry.page_id)
                            {
                                page.draft_version = entry.draft_version;
                            }
                        }
                        if shell
                            .conflict
                            .as_ref()
                            .is_some_and(|c| c.page_id == page_id)
                        {
                            shell.conflict = None;
                        }
                        shell.start_save_flash(SaveVisual::SyncedFlash(seq), seq, cx);
                        if shell.pending_remote_reload {
                            shell.pending_remote_reload = false;
                            shell.reload_from_remote(cx);
                        }
                    }
                    Ok(SyncSaveOutcome::Conflict(conflict)) => {
                        shell.conflict = Some(conflict);
                        shell.save_visual = SaveVisual::Idle;
                    }
                    Err(err) => {
                        if err.is_offline() {
                            shell.save_visual = SaveVisual::Offline;
                        } else {
                            shell.save_visual = SaveVisual::Error(err.to_string());
                        }
                    }
                }
                cx.notify();
            });
        }));
    }

    fn start_save_flash(&mut self, visual: SaveVisual, seq: u64, cx: &mut Context<Self>) {
        self.save_visual = visual;
        self.flash_clear_task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(2300))
                .await;
            let _ = this.update(cx, |shell, cx| {
                let matches_seq = matches!(
                    shell.save_visual,
                    SaveVisual::SavedFlash(s) | SaveVisual::SyncedFlash(s) if s == seq
                );
                if matches_seq {
                    shell.save_visual = SaveVisual::Idle;
                    cx.notify();
                }
            });
        }));
    }

    fn show_toast(&mut self, toast: Toast, duration_ms: u64, cx: &mut Context<Self>) {
        self.toast_seq += 1;
        self.toast = Some(toast);
        self.toast_clear_task = Some(cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(duration_ms))
                .await;
            let _ = this.update(cx, |shell, cx| {
                shell.toast = None;
                cx.notify();
            });
        }));
        cx.notify();
    }

    pub fn toggle_sidebar(&mut self, cx: &mut Context<Self>) {
        self.data.sidebar_open = !self.data.sidebar_open;
        self.sidebar_anim_seq += 1;
        self.open_menu = None;
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    pub fn toggle_theme(&mut self, cx: &mut Context<Self>) {
        self.data.theme = self.data.theme.toggle();
        let palette = self.palette();
        self.editor.update(cx, |ed, cx| ed.set_palette(palette, cx));
        self.title_input
            .update(cx, |t, cx| t.set_palette(palette, cx));
        if let Some(search) = &self.search {
            search.input.update(cx, |i, cx| i.set_palette(palette, cx));
        }
        if let Some(rename) = &self.rename {
            rename.input.update(cx, |i, cx| i.set_palette(palette, cx));
        }
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    pub fn toggle_folder(&mut self, folder_id: &str, cx: &mut Context<Self>) {
        if self.data.toggle_folder(folder_id) {
            self.schedule_debounced_save(cx);
            cx.notify();
        }
    }

    pub fn create_folder(&mut self, cx: &mut Context<Self>) {
        self.create_folder_in(None, cx);
    }

    pub fn create_folder_in(&mut self, parent_id: Option<String>, cx: &mut Context<Self>) {
        self.open_menu = None;
        self.cancel_rename(cx);
        self.data.create_folder_in(parent_id);
        self.persist_now(cx);
        cx.notify();
    }

    pub fn select_directory(&mut self, folder_id: Option<String>, cx: &mut Context<Self>) {
        self.open_menu = None;
        self.cancel_rename(cx);
        if let Some(ref fid) = folder_id
            && !self.data.folders.iter().any(|f| f.id == *fid)
        {
            return;
        }
        let next_view = WorkspaceView::Directory { folder_id };
        if self.data.active_view == next_view {
            return;
        }
        if self.save_task.is_some() {
            self.persist_now(cx);
        }
        self.data.active_view = next_view;
        self.canvas_scroll.set_offset(point(px(0.), px(0.)));
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    pub fn set_directory_layout(&mut self, layout: DirectoryLayout, cx: &mut Context<Self>) {
        if self.data.directory_layout == layout {
            return;
        }
        self.data.directory_layout = layout;
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    pub fn toggle_folder_menu(&mut self, folder_id: &str, cx: &mut Context<Self>) {
        if matches!(&self.open_menu, Some(OpenMenu::Folder(id)) if id == folder_id) {
            self.open_menu = None;
        } else {
            self.open_menu = Some(OpenMenu::Folder(folder_id.to_owned()));
        }
        cx.notify();
    }

    pub fn start_rename_folder(
        &mut self,
        folder_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        let Some(folder) = self.data.folders.iter().find(|f| f.id == folder_id) else {
            return;
        };
        let palette = self.palette();
        let initial = folder.name.clone();
        let fid = folder_id.to_owned();
        let input = cx.new(|cx| {
            let mut ti = TextInput::new(
                "sidebar-rename-folder-input",
                "Folder name",
                initial,
                px(12.),
                FontWeight::MEDIUM,
                palette,
                cx,
            );
            ti.select_all(cx);
            ti
        });
        let sub = cx.subscribe_in(&input, window, move |this, input, event, window, cx| {
            match event {
                TextInputEvent::Submit => {
                    let next_name = input.read(cx).text().trim().to_owned();
                    this.commit_rename_folder(&fid, next_name, cx);
                    if matches!(this.data.active_view, WorkspaceView::File { .. }) {
                        this.focus_editor(window, cx);
                    }
                }
                TextInputEvent::Escape => {
                    this.cancel_rename(cx);
                    if matches!(this.data.active_view, WorkspaceView::File { .. }) {
                        this.focus_editor(window, cx);
                    }
                }
                _ => {}
            }
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.rename = Some(RenameState {
            target: RenameTarget::Folder(folder_id.to_owned()),
            input,
            _sub: sub,
        });
        cx.notify();
    }

    fn commit_rename_folder(&mut self, folder_id: &str, next_name: String, cx: &mut Context<Self>) {
        let changed = self.data.rename_folder(folder_id, next_name);
        self.rename = None;
        if changed {
            self.persist_now(cx);
        }
        cx.notify();
    }

    pub fn move_folder_to(
        &mut self,
        folder_id: &str,
        target_parent_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        self.cancel_rename(cx);
        if self.data.move_folder(folder_id, target_parent_id) {
            self.persist_now(cx);
            cx.notify();
        }
    }

    pub fn delete_folder(&mut self, folder_id: &str, cx: &mut Context<Self>) {
        self.open_menu = None;
        self.cancel_rename(cx);
        let Some(name) = self.data.folder_name(Some(folder_id)).map(str::to_owned) else {
            return;
        };
        if self.data.delete_folder(folder_id) {
            self.persist_now(cx);
            self.show_toast(Toast::Notice(format!("Deleted folder \"{name}\"")), 2600, cx);
        }
    }

    pub fn select_page(&mut self, page_id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.open_menu = None;
        self.cancel_rename(cx);
        let target_view = WorkspaceView::File {
            page_id: page_id.to_owned(),
        };
        if self.data.active_view == target_view && self.data.active_page_id == page_id {
            return;
        }
        // Flush any pending edit before switching pages.
        if self.save_task.is_some() {
            self.persist_now(cx);
        }
        let Some(page) = self.data.pages.iter().find(|p| p.id == page_id).cloned() else {
            return;
        };
        self.data.active_page_id = page.id.clone();
        self.data.active_view = target_view;
        self.load_page_into_views(&page, cx);
        self.focus_editor(window, cx);
        self.schedule_debounced_save(cx);
        cx.notify();
    }

    pub fn create_page(
        &mut self,
        folder_id: Option<String>,
        title: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        self.cancel_rename(cx);
        let focus_title = title.is_empty();
        let page = self.data.create_page(folder_id, title).clone();
        self.load_page_into_views(&page, cx);
        if focus_title {
            let handle = self.title_input.read(cx).focus_handle(cx);
            window.focus(&handle, cx);
        } else {
            self.editor.update(cx, |ed, cx| ed.focus_start(window, cx));
        }
        self.persist_now(cx);
        cx.notify();
    }

    pub fn toggle_page_menu(&mut self, page_id: &str, cx: &mut Context<Self>) {
        if matches!(&self.open_menu, Some(OpenMenu::Page(id)) if id == page_id) {
            self.open_menu = None;
        } else {
            self.open_menu = Some(OpenMenu::Page(page_id.to_owned()));
        }
        cx.notify();
    }

    pub fn start_rename_page(
        &mut self,
        page_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        let Some(page) = self.data.pages.iter().find(|p| p.id == page_id) else {
            return;
        };
        let palette = self.palette();
        let initial = page.title.clone();
        let pid = page_id.to_owned();
        let input = cx.new(|cx| {
            let mut ti = TextInput::new(
                "sidebar-rename-input",
                "Untitled",
                initial,
                px(13.),
                FontWeight::MEDIUM,
                palette,
                cx,
            );
            ti.select_all(cx);
            ti
        });
        let sub = cx.subscribe_in(&input, window, move |this, input, event, window, cx| {
            match event {
                TextInputEvent::Submit => {
                    let next_title = input.read(cx).text().trim().to_owned();
                    this.commit_rename(&pid, next_title, cx);
                    this.focus_editor(window, cx);
                }
                TextInputEvent::Escape => {
                    this.cancel_rename(cx);
                    this.focus_editor(window, cx);
                }
                _ => {}
            }
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.rename = Some(RenameState {
            target: RenameTarget::Page(page_id.to_owned()),
            input,
            _sub: sub,
        });
        cx.notify();
    }

    fn commit_rename(&mut self, page_id: &str, next_title: String, cx: &mut Context<Self>) {
        self.data.rename_page(page_id, next_title.clone());
        if self.data.active_page_id == page_id {
            self.title_input
                .update(cx, |t, cx| t.set_text(next_title, cx));
        }
        self.rename = None;
        self.persist_now(cx);
        cx.notify();
    }

    fn cancel_rename(&mut self, cx: &mut Context<Self>) {
        if self.rename.take().is_some() {
            cx.notify();
        }
    }

    pub fn copy_page_markdown(&mut self, page_id: &str, cx: &mut Context<Self>) {
        self.open_menu = None;
        let Some(page) = self.data.pages.iter().find(|p| p.id == page_id) else {
            return;
        };
        let md = doc_to_markdown(&page.title, &page.doc);
        cx.write_to_clipboard(ClipboardItem::new_string(md));
        self.show_toast(Toast::Notice("Copied Markdown to clipboard".into()), 2200, cx);
    }

    pub fn duplicate_page(&mut self, page_id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.open_menu = None;
        if let Some(new_id) = self.data.duplicate_page(page_id) {
            self.select_page(&new_id, window, cx);
            self.persist_now(cx);
        }
    }

    pub fn move_page_to_folder(
        &mut self,
        page_id: &str,
        folder_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        self.cancel_rename(cx);
        if self.data.move_page(page_id, folder_id) {
            self.persist_now(cx);
            cx.notify();
        }
    }

    pub fn reorder_page(
        &mut self,
        page_id: &str,
        target_page_id: &str,
        position: DropPosition,
        cx: &mut Context<Self>,
    ) {
        self.open_menu = None;
        self.cancel_rename(cx);
        if self.data.reorder_page(page_id, target_page_id, position) {
            self.persist_now(cx);
            cx.notify();
        }
    }

    pub fn drop_page_to_root(&mut self, page_id: &str, cx: &mut Context<Self>) {
        self.open_menu = None;
        self.cancel_rename(cx);
        if self.data.move_page_to_root_end(page_id) {
            self.persist_now(cx);
            cx.notify();
        }
    }

    pub fn delete_page(&mut self, page_id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.open_menu = None;
        let Some((removed, idx, active_changed)) = self.data.delete_page(page_id) else {
            return;
        };

        if active_changed && let Some(next_page) = self.data.active_page().cloned() {
            self.load_page_into_views(&next_page, cx);
            if matches!(self.data.active_view, WorkspaceView::File { .. }) {
                self.focus_editor(window, cx);
            }
        }

        self.persist_now(cx);
        self.show_toast(
            Toast::UndoDelete {
                page: removed,
                index: idx,
            },
            5000,
            cx,
        );
    }

    fn undo_delete(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(Toast::UndoDelete { page, index }) = self.toast.take() else {
            return;
        };
        self.toast_clear_task = None;
        let restored_id = self.data.restore_page(page, index);
        self.select_page(&restored_id, window, cx);
        self.persist_now(cx);
    }

    pub fn reset_workspace(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let theme = self.data.theme;
        let workspace_id = self.data.workspace_id.clone();
        self.data = WorkspaceData::seed();
        self.data.theme = theme;
        self.data.workspace_id = workspace_id;
        self.open_menu = None;
        self.cancel_rename(cx);
        if let Some(page) = self.data.active_page().cloned() {
            self.load_page_into_views(&page, cx);
        }
        self.focus_editor(window, cx);
        self.persist_now(cx);
        self.show_toast(Toast::Notice("Workspace reset to welcome notes".into()), 2400, cx);
    }

    pub fn open_search_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.open_menu = None;
        let palette = self.palette();
        let input = cx.new(|cx| {
            TextInput::new(
                "search-palette-input",
                "Search notes or type to create…",
                String::new(),
                px(15.),
                FontWeight::NORMAL,
                palette,
                cx,
            )
        });
        let sub = cx.subscribe_in(&input, window, |this, input, event, window, cx| {
            match event {
                TextInputEvent::Changed(_) => {
                    if let Some(search) = &mut this.search {
                        search.active_index = 0;
                    }
                    cx.notify();
                }
                TextInputEvent::Escape => {
                    this.close_search_palette(window, cx);
                }
                TextInputEvent::ArrowDown | TextInputEvent::ArrowUp | TextInputEvent::Submit => {
                    let query = input.read(cx).text().to_owned();
                    let rows = build_palette_rows(this, &query);
                    match event {
                        TextInputEvent::ArrowDown if !rows.is_empty() => {
                            if let Some(search) = &mut this.search {
                                search.active_index = (search.active_index + 1) % rows.len();
                            }
                            cx.notify();
                        }
                        TextInputEvent::ArrowUp if !rows.is_empty() => {
                            if let Some(search) = &mut this.search {
                                search.active_index = search
                                    .active_index
                                    .checked_sub(1)
                                    .unwrap_or(rows.len() - 1);
                            }
                            cx.notify();
                        }
                        TextInputEvent::Submit => {
                            let active_idx = this.search.as_ref().map_or(0, |s| s.active_index);
                            if let Some(chosen) = rows.get(active_idx).cloned() {
                                this.close_search_palette(window, cx);
                                match chosen {
                                    PaletteRow::OpenPage { page_id, .. } => {
                                        this.select_page(&page_id, window, cx);
                                    }
                                    PaletteRow::CreatePage { title } => {
                                        this.create_page(None, title, window, cx);
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.search = Some(SearchPaletteState {
            input,
            active_index: 0,
            _sub: sub,
        });
        cx.notify();
    }

    pub fn close_search_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.search.take().is_some() {
            if matches!(self.data.active_view, WorkspaceView::File { .. }) {
                self.focus_editor(window, cx);
            }
            cx.notify();
        }
    }

    fn render_file_view(&self, page_id: &str) -> AnyElement {
        let kind = self
            .data
            .pages
            .iter()
            .find(|p| p.id == page_id)
            .or_else(|| self.data.active_page())
            .map_or(FileKind::Note, |p| p.kind);

        match kind {
            FileKind::Note => div()
                .w_full()
                .flex()
                .justify_center()
                .px_10()
                .pt_10()
                .pb_24()
                .child(
                    div()
                        .w_full()
                        .max_w(px(724.))
                        .flex()
                        .flex_col()
                        .gap_5()
                        .child(div().pl(px(44.)).child(self.title_input.clone()))
                        .child(self.editor.clone()),
                )
                .into_any_element(),
        }
    }

    pub fn set_palette_index(&mut self, idx: usize, cx: &mut Context<Self>) {
        if let Some(search) = &mut self.search
            && search.active_index != idx
        {
            search.active_index = idx;
            cx.notify();
        }
    }
    fn render_toast_overlay(
        &self,
        palette: ThemePalette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let toast = self.toast.as_ref()?;
        let inner: AnyElement = match toast {
            Toast::UndoDelete { page, .. } => {
                let name = page.display_title().to_owned();
                div()
                    .flex()
                    .items_center()
                    .gap_3()
                    .child(
                        div()
                            .text_xs()
                            .text_color(palette.bubble_ink)
                            .child(format!("Deleted \"{name}\"")),
                    )
                    .child(
                        button("toast-undo-btn", ButtonVariant::Accent, palette)
                            .py(px(2.))
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.undo_delete(window, cx);
                            }))
                            .child("Undo"),
                    )
                    .into_any_element()
            }
            Toast::Notice(msg) => div()
                .text_xs()
                .text_color(palette.bubble_ink)
                .child(msg.clone())
                .into_any_element(),
        };

        let toast_seq = self.toast_seq;
        Some(
            div()
                .absolute()
                .bottom_5()
                .left_0()
                .right_0()
                .flex()
                .justify_center()
                .child(
                    div()
                        .child(
                            floating_pill(palette)
                                .px(px(14.))
                                .py(px(8.))
                                .rounded(px(RADIUS_XL))
                                .shadow_lg()
                                .child(inner),
                        )
                        .with_animation(
                            SharedString::from(format!("toast-enter-{toast_seq}")),
                            Animation::new(Duration::from_millis(160))
                                .with_easing(ease_out_quint()),
                            |el, delta| el.opacity(delta).mb(px(-8. * (1.0 - delta))),
                        ),
                )
                .into_any_element(),
        )
    }
}

impl Render for AppShell {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.palette();

        let search_overlay: Option<AnyElement> = self.search.as_ref().map(|search| {
            let input = search.input.clone();
            let query = input.read(cx).text().to_owned();
            let rows = build_palette_rows(self, &query);
            let active_idx = search.active_index.min(rows.len().saturating_sub(1));
            search_palette::render_search_palette(&input, &rows, active_idx, palette, cx)
                .into_any_element()
        });
        let toast_overlay = self.render_toast_overlay(palette, cx);

        div()
            .id("typespace-root")
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(palette.canvas)
            .text_color(palette.ink)
            .font_family(palette.ui_font())
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &ToggleSidebar, _, cx| {
                this.toggle_sidebar(cx);
            }))
            .on_action(cx.listener(|this, _: &OpenSearch, window, cx| {
                if this.search.is_some() {
                    this.close_search_palette(window, cx);
                } else {
                    this.open_search_palette(window, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &NewPage, window, cx| {
                let target_folder = match &this.data.active_view {
                    WorkspaceView::Directory { folder_id } => folder_id.clone(),
                    WorkspaceView::File { .. } => None,
                };
                this.create_page(target_folder, String::new(), window, cx);
            }))
            .on_action(cx.listener(|this, _: &ToggleTheme, _, cx| {
                this.toggle_theme(cx);
            }))
            .on_action(cx.listener(|this, _: &ResetWorkspace, window, cx| {
                this.reset_workspace(window, cx);
            }))
            .on_action(|_: &Quit, _, cx| {
                cx.quit();
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    if this.open_menu.is_some() {
                        this.open_menu = None;
                        cx.notify();
                    }
                }),
            )
            .flex()
            // Zone 1: Collapsible Sidebar with smooth GPUI reveal
            .when(self.data.sidebar_open, |el| {
                let anim_seq = self.sidebar_anim_seq;
                let sidebar_el = sidebar::render_sidebar(self, palette, cx);
                if anim_seq == 0 {
                    el.child(sidebar_el)
                } else {
                    el.child(
                        div()
                            .h_full()
                            .overflow_hidden()
                            .flex_shrink_0()
                            .child(sidebar_el)
                            .with_animation(
                                SharedString::from(format!("sidebar-open-{anim_seq}")),
                                Animation::new(Duration::from_millis(MOTION_SIDEBAR_MS))
                                    .with_easing(ease_out_quint()),
                                |el, delta| el.w(px(SIDEBAR_WIDTH * delta)).opacity(0.4 + 0.6 * delta),
                            ),
                    )
                }
            })
            // Zone 2: Sticky Header + Centered Scrollable ProseMirror Canvas
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .h_full()
                    .overflow_hidden()
                    .flex()
                    .flex_col()
                    .bg(palette.canvas)
                    .child(header::render_header(self, palette, cx))
                    .child(
                        div()
                            .relative()
                            .flex_1()
                            .min_h_0()
                            .w_full()
                            .overflow_hidden()
                            .child(
                                div()
                                    .id("canvas-scroll")
                                    .size_full()
                                    .overflow_y_scroll()
                                    .track_scroll(&self.canvas_scroll)
                                    .child(match &self.data.active_view {
                                        WorkspaceView::Directory { folder_id } => {
                                            directory_view::render_directory_view(
                                                self,
                                                folder_id.as_deref(),
                                                palette,
                                                cx,
                                            )
                                            .into_any_element()
                                        }
                                        WorkspaceView::File { page_id } => {
                                            self.render_file_view(page_id)
                                        }
                                    }),
                            )
                            .child(render_vertical_scrollbar(
                                self.canvas_scroll.clone(),
                                palette.border_strong,
                            )),
                    )
                    .children(toast_overlay),
            )
            .children(search_overlay)
    }
}

/// Paint a whisper-quiet vertical scrollbar thumb along the right edge when content overflows.
fn render_vertical_scrollbar(scroll_handle: ScrollHandle, thumb_color: Hsla) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            let max_y = f32::from(scroll_handle.max_offset().y);
            let view_h = f32::from(bounds.size.height);
            if max_y <= 1.0 || view_h <= 20.0 {
                return;
            }
            let total_h = view_h + max_y;
            let track_pad = 6.0_f32;
            let track_h = (view_h - track_pad * 2.0).max(20.0);
            let thumb_h = ((view_h / total_h) * track_h).clamp(28.0, track_h);
            let scrolled = (-f32::from(scroll_handle.offset().y)).clamp(0.0, max_y);
            let thumb_y = track_pad + (scrolled / max_y) * (track_h - thumb_h);
            let thumb_w = 5.0_f32;
            let thumb_bounds = Bounds::new(
                point(
                    bounds.right() - px(thumb_w + 4.0),
                    bounds.top() + px(thumb_y),
                ),
                size(px(thumb_w), px(thumb_h)),
            );
            window.paint_quad(fill(thumb_bounds, thumb_color.opacity(0.65)).corner_radii(px(3.0)));
        },
    )
    .absolute()
    .inset_0()
}
