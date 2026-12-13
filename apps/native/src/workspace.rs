use std::collections::{HashMap, HashSet};
use std::error::Error;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::default_workspace_id;
use crate::schema::empty_doc;
use typespace_ui::{Icon, ThemeMode};

fn default_draft_version() -> i64 {
    1
}

#[derive(Debug)]
pub enum SaveError {
    Serialize(serde_json::Error),
    Io(std::io::Error),
}

impl fmt::Display for SaveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Serialize(err) => write!(f, "serialization failed: {err}"),
            Self::Io(err) => write!(f, "I/O error: {err}"),
        }
    }
}

impl Error for SaveError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Serialize(err) => Some(err),
            Self::Io(err) => Some(err),
        }
    }
}

impl From<serde_json::Error> for SaveError {
    fn from(err: serde_json::Error) -> Self {
        Self::Serialize(err)
    }
}

impl From<std::io::Error> for SaveError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

pub const SORT_ORDER_STEP: i64 = 1024;

fn next_sort_order(orders: impl Iterator<Item = i64>) -> i64 {
    orders.max().map_or(0, |m| m + SORT_ORDER_STEP)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DropPosition {
    Before,
    After,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FileKind {
    #[default]
    Note,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileKindDescriptor {
    pub kind: FileKind,
    pub label: &'static str,
    pub plural_label: &'static str,
    pub icon: Icon,
    pub placeholder_title: &'static str,
    pub supports_markdown_export: bool,
}

pub const FILE_TYPE_REGISTRY: &[FileKindDescriptor] = &[FileKindDescriptor {
    kind: FileKind::Note,
    label: "Note",
    plural_label: "Notes",
    icon: Icon::File,
    placeholder_title: "Untitled",
    supports_markdown_export: true,
}];

impl FileKind {
    pub fn descriptor(self) -> &'static FileKindDescriptor {
        FILE_TYPE_REGISTRY
            .iter()
            .find(|descriptor| descriptor.kind == self)
            .expect("every FileKind must be registered in FILE_TYPE_REGISTRY")
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DirectoryLayout {
    #[default]
    List,
    Grid,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WorkspaceView {
    Directory { folder_id: Option<String> },
    File { page_id: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BreadcrumbSegment {
    Root { label: String },
    Folder { label: String, folder_id: String },
    File { label: String, page_id: String },
}

impl BreadcrumbSegment {
    pub fn label(&self) -> &str {
        match self {
            Self::Root { label } | Self::Folder { label, .. } | Self::File { label, .. } => label,
        }
    }

    pub fn directory_target(&self) -> Option<Option<String>> {
        match self {
            Self::Root { .. } => Some(None),
            Self::Folder { folder_id, .. } => Some(Some(folder_id.clone())),
            Self::File { .. } => None,
        }
    }
}

#[derive(Clone, Debug)]
pub enum SidebarTreeEntry<'a> {
    Folder {
        folder: &'a Folder,
        depth: usize,
        has_children: bool,
    },
    File {
        page: &'a Page,
        depth: usize,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
    pub is_open: bool,
    pub sort_order: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Page {
    pub id: String,
    pub folder_id: Option<String>,
    #[serde(default)]
    pub kind: FileKind,
    pub title: String,
    pub doc: Value,
    pub sort_order: i64,
    #[serde(default = "default_draft_version")]
    pub draft_version: i64,
    pub updated_at: u64,
}

impl Page {
    pub fn display_title(&self) -> &str {
        if self.title.trim().is_empty() {
            self.kind.descriptor().placeholder_title
        } else {
            self.title.as_str()
        }
    }
}

#[derive(Deserialize)]
struct RawWorkspaceData {
    #[serde(default = "default_workspace_id")]
    workspace_id: String,
    folders: Vec<Folder>,
    pages: Vec<Page>,
    active_page_id: String,
    #[serde(default)]
    active_view: Option<WorkspaceView>,
    #[serde(default)]
    directory_layout: DirectoryLayout,
    theme: ThemeMode,
    sidebar_open: bool,
}

impl From<RawWorkspaceData> for WorkspaceData {
    fn from(raw: RawWorkspaceData) -> Self {
        let active_view = raw.active_view.unwrap_or_else(|| WorkspaceView::File {
            page_id: raw.active_page_id.clone(),
        });
        Self {
            workspace_id: raw.workspace_id,
            folders: raw.folders,
            pages: raw.pages,
            active_page_id: raw.active_page_id,
            active_view,
            directory_layout: raw.directory_layout,
            theme: raw.theme,
            sidebar_open: raw.sidebar_open,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(from = "RawWorkspaceData")]
pub struct WorkspaceData {
    #[serde(default = "default_workspace_id")]
    pub workspace_id: String,
    pub folders: Vec<Folder>,
    pub pages: Vec<Page>,
    pub active_page_id: String,
    pub active_view: WorkspaceView,
    #[serde(default)]
    pub directory_layout: DirectoryLayout,
    pub theme: ThemeMode,
    pub sidebar_open: bool,
}

impl WorkspaceData {
    pub fn seed() -> Self {
        let now = now_millis();
        Self {
            workspace_id: default_workspace_id(),
            folders: vec![
                Folder {
                    id: "fld-notes".into(),
                    parent_id: None,
                    name: "Notes".into(),
                    is_open: true,
                    sort_order: 0,
                },
                Folder {
                    id: "fld-projects".into(),
                    parent_id: None,
                    name: "Projects".into(),
                    is_open: true,
                    sort_order: 1024,
                },
            ],
            pages: vec![
                Page {
                    id: "page-1".into(),
                    folder_id: Some("fld-notes".into()),
                    kind: FileKind::Note,
                    title: "Welcome to Typespace".into(),
                    doc: welcome_doc(),
                    sort_order: 0,
                    draft_version: 1,
                    updated_at: now,
                },
                Page {
                    id: "page-2".into(),
                    folder_id: Some("fld-projects".into()),
                    kind: FileKind::Note,
                    title: "Project Brief".into(),
                    doc: project_brief_doc(),
                    sort_order: 1024,
                    draft_version: 1,
                    updated_at: now,
                },
                Page {
                    id: "page-3".into(),
                    folder_id: None,
                    kind: FileKind::Note,
                    title: "Scratchpad".into(),
                    doc: empty_doc(),
                    sort_order: 2048,
                    draft_version: 1,
                    updated_at: now,
                },
            ],
            active_page_id: "page-1".into(),
            active_view: WorkspaceView::File {
                page_id: "page-1".into(),
            },
            directory_layout: DirectoryLayout::List,
            theme: ThemeMode::Light,
            sidebar_open: true,
        }
    }

    pub fn active_page(&self) -> Option<&Page> {
        self.pages
            .iter()
            .find(|p| p.id == self.active_page_id)
            .or_else(|| self.pages.first())
    }

    pub fn active_page_mut(&mut self) -> Option<&mut Page> {
        let idx = self
            .pages
            .iter()
            .position(|p| p.id == self.active_page_id)
            .unwrap_or(0);
        self.pages.get_mut(idx)
    }

    pub fn folder_name(&self, folder_id: Option<&str>) -> Option<&str> {
        let id = folder_id?;
        self.folders
            .iter()
            .find(|f| f.id == id)
            .map(|f| f.name.as_str())
    }

    pub fn folder_path_label(&self, folder_id: Option<&str>) -> Option<String> {
        let id = folder_id?;
        let ancestors = self.folder_ancestors(id);
        if ancestors.is_empty() {
            return None;
        }
        Some(
            ancestors
                .into_iter()
                .map(|f| f.name.as_str())
                .collect::<Vec<_>>()
                .join(" / "),
        )
    }

    /// Return the ancestor chain from root-most folder down to `folder_id` (inclusive).
    /// Mirrors `getFolderAncestors` in `packages/shared/src/domain/filesystem.ts` and is cycle-safe.
    pub fn folder_ancestors(&self, folder_id: &str) -> Vec<&Folder> {
        let by_id: HashMap<&str, &Folder> =
            self.folders.iter().map(|f| (f.id.as_str(), f)).collect();
        let mut visited: HashSet<&str> = HashSet::new();
        let mut reversed: Vec<&Folder> = Vec::new();
        let mut current = Some(folder_id);

        while let Some(id) = current {
            if !visited.insert(id) {
                break;
            }
            let Some(&folder) = by_id.get(id) else {
                break;
            };
            reversed.push(folder);
            current = folder.parent_id.as_deref();
        }

        reversed.reverse();
        reversed
    }

    /// Build clickable full-path breadcrumb segments for the current `active_view`.
    /// Mirrors `getBreadcrumbSegments` in `packages/shared/src/domain/filesystem.ts`.
    pub fn breadcrumb_segments(&self) -> Vec<BreadcrumbSegment> {
        let mut segments = vec![BreadcrumbSegment::Root {
            label: "Workspace".to_owned(),
        }];

        match &self.active_view {
            WorkspaceView::Directory { folder_id } => {
                if let Some(fid) = folder_id {
                    for folder in self.folder_ancestors(fid) {
                        segments.push(BreadcrumbSegment::Folder {
                            label: folder.name.clone(),
                            folder_id: folder.id.clone(),
                        });
                    }
                }
            }
            WorkspaceView::File { page_id } => {
                let Some(page) = self.pages.iter().find(|p| p.id == *page_id) else {
                    return segments;
                };
                if let Some(fid) = &page.folder_id {
                    for folder in self.folder_ancestors(fid) {
                        segments.push(BreadcrumbSegment::Folder {
                            label: folder.name.clone(),
                            folder_id: folder.id.clone(),
                        });
                    }
                }
                segments.push(BreadcrumbSegment::File {
                    label: page.display_title().to_owned(),
                    page_id: page.id.clone(),
                });
            }
        }

        segments
    }

    /// Return direct child folders and direct child pages inside `folder_id` (`None` = root).
    /// Mirrors `getDirectoryChildren` in `packages/shared/src/domain/filesystem.ts`.
    pub fn directory_children(&self, folder_id: Option<&str>) -> (Vec<&Folder>, Vec<&Page>) {
        let child_folders = self
            .folders
            .iter()
            .filter(|f| f.parent_id.as_deref() == folder_id)
            .collect();
        let child_pages = self
            .pages
            .iter()
            .filter(|p| p.folder_id.as_deref() == folder_id)
            .collect();
        (child_folders, child_pages)
    }

    /// Return all descendant folder IDs under `folder_id` (cycle-safe).
    /// Mirrors `getDescendantFolderIds` in `packages/shared/src/domain/filesystem.ts`.
    pub fn descendant_folder_ids(&self, folder_id: &str) -> HashSet<String> {
        let mut children_by_parent: HashMap<&str, Vec<&str>> = HashMap::new();
        for folder in &self.folders {
            if let Some(pid) = folder.parent_id.as_deref() {
                children_by_parent
                    .entry(pid)
                    .or_default()
                    .push(folder.id.as_str());
            }
        }

        let mut visited: HashSet<&str> = HashSet::from([folder_id]);
        let mut descendants: HashSet<String> = HashSet::new();
        let mut stack: Vec<&str> = vec![folder_id];

        while let Some(current) = stack.pop() {
            if let Some(children) = children_by_parent.get(current) {
                for &child_id in children {
                    if visited.insert(child_id) {
                        descendants.insert(child_id.to_owned());
                        stack.push(child_id);
                    }
                }
            }
        }

        descendants
    }

    /// Return whether moving `folder_id` under `target_parent_id` (`None` = root) is valid.
    /// Mirrors `canMoveFolderInto` in `packages/shared/src/domain/filesystem.ts`.
    pub fn can_move_folder_into(&self, folder_id: &str, target_parent_id: Option<&str>) -> bool {
        if !self.folders.iter().any(|f| f.id == folder_id) {
            return false;
        }
        let Some(target) = target_parent_id else {
            return true;
        };
        if target == folder_id {
            return false;
        }
        if !self.folders.iter().any(|f| f.id == target) {
            return false;
        }
        !self.descendant_folder_ids(folder_id).contains(target)
    }

    /// Flatten the folder & file hierarchy for the recursive sidebar tree (cycle-safe, respects `is_open`).
    /// Mirrors `flattenSidebarTree` in `packages/shared/src/domain/filesystem.ts`.
    pub fn flatten_sidebar_tree(&self) -> Vec<SidebarTreeEntry<'_>> {
        let folder_ids: HashSet<&str> = self.folders.iter().map(|f| f.id.as_str()).collect();
        let mut children_by_parent: HashMap<&str, Vec<&Folder>> = HashMap::new();
        for folder in &self.folders {
            if let Some(pid) = folder.parent_id.as_deref() {
                children_by_parent.entry(pid).or_default().push(folder);
            }
        }
        let mut pages_by_folder: HashMap<&str, Vec<&Page>> = HashMap::new();
        for page in &self.pages {
            if let Some(fid) = page.folder_id.as_deref() {
                pages_by_folder.entry(fid).or_default().push(page);
            }
        }

        let mut visited: HashSet<&str> = HashSet::new();
        let mut entries: Vec<SidebarTreeEntry<'_>> = Vec::new();

        fn visit_folder<'a>(
            folder: &'a Folder,
            depth: usize,
            children_by_parent: &HashMap<&str, Vec<&'a Folder>>,
            pages_by_folder: &HashMap<&str, Vec<&'a Page>>,
            visited: &mut HashSet<&'a str>,
            entries: &mut Vec<SidebarTreeEntry<'a>>,
        ) {
            if !visited.insert(folder.id.as_str()) {
                return;
            }
            let child_folders: Vec<&'a Folder> = children_by_parent
                .get(folder.id.as_str())
                .map(|children| {
                    children
                        .iter()
                        .copied()
                        .filter(|child| !visited.contains(child.id.as_str()))
                        .collect()
                })
                .unwrap_or_default();
            let child_pages: &[&'a Page] = pages_by_folder
                .get(folder.id.as_str())
                .map_or(&[], Vec::as_slice);

            entries.push(SidebarTreeEntry::Folder {
                folder,
                depth,
                has_children: !child_folders.is_empty() || !child_pages.is_empty(),
            });

            if !folder.is_open {
                return;
            }

            for child in child_folders {
                visit_folder(
                    child,
                    depth + 1,
                    children_by_parent,
                    pages_by_folder,
                    visited,
                    entries,
                );
            }
            for &page in child_pages {
                entries.push(SidebarTreeEntry::File {
                    page,
                    depth: depth + 1,
                });
            }
        }

        for folder in &self.folders {
            let is_top_level = folder
                .parent_id
                .as_deref()
                .is_none_or(|pid| !folder_ids.contains(pid));
            if is_top_level {
                visit_folder(
                    folder,
                    0,
                    &children_by_parent,
                    &pages_by_folder,
                    &mut visited,
                    &mut entries,
                );
            }
        }

        for page in &self.pages {
            let is_root_file = page
                .folder_id
                .as_deref()
                .is_none_or(|fid| !folder_ids.contains(fid));
            if is_root_file {
                entries.push(SidebarTreeEntry::File { page, depth: 0 });
            }
        }

        entries
    }

    pub fn toggle_folder(&mut self, folder_id: &str) -> bool {
        if let Some(folder) = self.folders.iter_mut().find(|f| f.id == folder_id) {
            folder.is_open = !folder.is_open;
            return true;
        }
        false
    }

    /// Opens `folder_id` if collapsed. Returns `Ok(opened)` when found (or `None`),
    /// or `Err(())` when a `Some` folder ID does not exist.
    fn open_folder_if_collapsed(&mut self, folder_id: Option<&str>) -> Result<bool, ()> {
        let Some(fid) = folder_id else {
            return Ok(false);
        };
        let Some(folder) = self.folders.iter_mut().find(|f| f.id == fid) else {
            return Err(());
        };
        if folder.is_open {
            Ok(false)
        } else {
            folder.is_open = true;
            Ok(true)
        }
    }

    pub fn create_folder_in(&mut self, parent_id: Option<String>) -> &Folder {
        let valid_parent = parent_id.filter(|pid| self.folders.iter().any(|f| f.id == *pid));
        let _ = self.open_folder_if_collapsed(valid_parent.as_deref());
        let count = self.folders.len() + 1;
        let next_order = next_sort_order(self.folders.iter().map(|f| f.sort_order));
        self.folders.push(Folder {
            id: next_id("fld"),
            parent_id: valid_parent,
            name: format!("Folder {count}"),
            is_open: true,
            sort_order: next_order,
        });
        self.folders.last().expect("folder just pushed")
    }

    pub fn rename_folder(&mut self, folder_id: &str, name: String) -> bool {
        let trimmed = name.trim();
        let next_name = if trimmed.is_empty() {
            "Untitled"
        } else {
            trimmed
        };
        if let Some(folder) = self.folders.iter_mut().find(|f| f.id == folder_id) {
            if folder.name == next_name {
                return false;
            }
            folder.name = next_name.to_owned();
            return true;
        }
        false
    }

    pub fn move_folder(&mut self, folder_id: &str, target_parent_id: Option<String>) -> bool {
        if !self.can_move_folder_into(folder_id, target_parent_id.as_deref()) {
            return false;
        }
        let opened = self
            .open_folder_if_collapsed(target_parent_id.as_deref())
            .unwrap_or(false);
        let Some(folder) = self.folders.iter_mut().find(|f| f.id == folder_id) else {
            return false;
        };
        if folder.parent_id == target_parent_id {
            return opened;
        }
        folder.parent_id = target_parent_id;
        true
    }

    /// Delete `folder_id` and reparent both direct child folders and direct child pages to the
    /// deleted folder's `parent_id`, matching `reparentChildrenOnFolderDelete`.
    pub fn delete_folder(&mut self, folder_id: &str) -> bool {
        let Some(idx) = self.folders.iter().position(|f| f.id == folder_id) else {
            return false;
        };
        let target = self.folders.remove(idx);
        let next_parent_id = if target.parent_id.as_deref() == Some(folder_id) {
            None
        } else {
            target.parent_id
        };

        for folder in &mut self.folders {
            if folder.parent_id.as_deref() == Some(folder_id) {
                folder.parent_id = next_parent_id.clone();
            }
        }

        let now = now_millis();
        for page in &mut self.pages {
            if page.folder_id.as_deref() == Some(folder_id) {
                page.folder_id = next_parent_id.clone();
                page.updated_at = now;
            }
        }

        if matches!(
            &self.active_view,
            WorkspaceView::Directory { folder_id: Some(active_fid) } if active_fid == folder_id
        ) {
            self.active_view = WorkspaceView::Directory {
                folder_id: next_parent_id,
            };
        }

        true
    }

    pub fn create_page(&mut self, folder_id: Option<String>, title: String) -> &Page {
        let _ = self.open_folder_if_collapsed(folder_id.as_deref());
        let next_order = next_sort_order(self.pages.iter().map(|p| p.sort_order));
        let page = Page {
            id: next_id("page"),
            folder_id,
            kind: FileKind::Note,
            title,
            doc: empty_doc(),
            sort_order: next_order,
            draft_version: 1,
            updated_at: now_millis(),
        };
        self.active_page_id = page.id.clone();
        self.active_view = WorkspaceView::File {
            page_id: page.id.clone(),
        };
        self.pages.push(page);
        self.pages.last().expect("page just pushed")
    }

    pub fn rename_page(&mut self, page_id: &str, title: String) -> bool {
        if let Some(page) = self.pages.iter_mut().find(|p| p.id == page_id) {
            page.title = title;
            page.updated_at = now_millis();
            return true;
        }
        false
    }

    pub fn duplicate_page(&mut self, page_id: &str) -> Option<String> {
        let orig = self.pages.iter().find(|p| p.id == page_id)?.clone();
        let next_order = next_sort_order(self.pages.iter().map(|p| p.sort_order));
        let copy = Page {
            id: next_id("page"),
            folder_id: orig.folder_id,
            kind: orig.kind,
            title: if orig.title.trim().is_empty() {
                "Untitled copy".into()
            } else {
                format!("{} (Copy)", orig.title)
            },
            doc: orig.doc,
            sort_order: next_order,
            draft_version: 1,
            updated_at: now_millis(),
        };
        let new_id = copy.id.clone();
        self.pages.push(copy);
        Some(new_id)
    }

    fn reindex_page_sort_orders(&mut self) {
        for (idx, page) in self.pages.iter_mut().enumerate() {
            page.sort_order = (idx as i64) * SORT_ORDER_STEP;
        }
    }

    pub fn move_page(&mut self, page_id: &str, folder_id: Option<String>) -> bool {
        let Some(from_idx) = self.pages.iter().position(|p| p.id == page_id) else {
            return false;
        };

        let Ok(folder_opened) = self.open_folder_if_collapsed(folder_id.as_deref()) else {
            return false;
        };

        if self.pages[from_idx].folder_id == folder_id {
            return folder_opened;
        }

        let mut moved = self.pages.remove(from_idx);
        moved.folder_id = folder_id.clone();
        moved.updated_at = now_millis();

        let insert_idx = self
            .pages
            .iter()
            .rposition(|p| p.folder_id == folder_id)
            .map_or(self.pages.len(), |idx| idx + 1);
        self.pages.insert(insert_idx, moved);
        self.reindex_page_sort_orders();
        true
    }

    /// Reorder `page_id` immediately before or after `target_page_id`, adopting the target
    /// page's `folder_id` (and opening that folder if collapsed). Returns `false` if no
    /// visible change occurred.
    pub fn reorder_page(
        &mut self,
        page_id: &str,
        target_page_id: &str,
        position: DropPosition,
    ) -> bool {
        if page_id == target_page_id {
            return false;
        }
        let Some(source_idx) = self.pages.iter().position(|p| p.id == page_id) else {
            return false;
        };
        let Some(target_orig_idx) = self.pages.iter().position(|p| p.id == target_page_id) else {
            return false;
        };
        let target_folder_id = self.pages[target_orig_idx].folder_id.clone();
        let same_folder = self.pages[source_idx].folder_id == target_folder_id;
        let folder_opened = self
            .open_folder_if_collapsed(target_folder_id.as_deref())
            .unwrap_or(false);

        if same_folder && !folder_opened {
            let already_in_place = match position {
                DropPosition::Before => self.pages[..target_orig_idx]
                    .iter()
                    .rev()
                    .find(|p| p.folder_id == target_folder_id)
                    .is_some_and(|p| p.id == page_id),
                DropPosition::After => self.pages[target_orig_idx + 1..]
                    .iter()
                    .find(|p| p.folder_id == target_folder_id)
                    .is_some_and(|p| p.id == page_id),
            };
            if already_in_place {
                return false;
            }
        }

        let mut moved = self.pages.remove(source_idx);
        let Some(target_idx) = self.pages.iter().position(|p| p.id == target_page_id) else {
            self.pages.insert(source_idx, moved);
            return false;
        };
        let insert_idx = match position {
            DropPosition::Before => target_idx,
            DropPosition::After => target_idx + 1,
        };
        moved.folder_id = target_folder_id;
        moved.updated_at = now_millis();
        self.pages.insert(insert_idx, moved);
        self.reindex_page_sort_orders();
        true
    }

    /// Move `page_id` out of any folder to the end of the root notes section (or move an
    /// existing root page to the end of root if it is not already last).
    pub fn move_page_to_root_end(&mut self, page_id: &str) -> bool {
        let Some(page) = self.pages.iter().find(|p| p.id == page_id) else {
            return false;
        };
        if page.folder_id.is_some() {
            return self.move_page(page_id, None);
        }
        let Some(last_root_id) = self
            .pages
            .iter()
            .rev()
            .find(|p| p.folder_id.is_none())
            .map(|p| p.id.clone())
        else {
            return false;
        };
        if last_root_id == page_id {
            return false;
        }
        self.reorder_page(page_id, &last_root_id, DropPosition::After)
    }

    /// Remove `page_id` while guaranteeing at least one page remains active.
    /// Returns `(removed_page, original_index, active_page_changed)`.
    pub fn delete_page(&mut self, page_id: &str) -> Option<(Page, usize, bool)> {
        let idx = self.pages.iter().position(|p| p.id == page_id)?;
        let removed = self.pages.remove(idx);

        if self.pages.is_empty() {
            self.pages.push(Page {
                id: next_id("page"),
                folder_id: None,
                kind: FileKind::Note,
                title: String::new(),
                doc: empty_doc(),
                sort_order: 0,
                draft_version: 1,
                updated_at: now_millis(),
            });
        }

        let active_changed = self.active_page_id == removed.id;
        if active_changed {
            let next_idx = idx.min(self.pages.len() - 1);
            self.active_page_id = self.pages[next_idx].id.clone();
        }
        if matches!(&self.active_view, WorkspaceView::File { page_id } if page_id == &removed.id) {
            self.active_view = WorkspaceView::File {
                page_id: self.active_page_id.clone(),
            };
        }
        Some((removed, idx, active_changed))
    }

    pub fn restore_page(&mut self, page: Page, index: usize) -> String {
        let insert_idx = index.min(self.pages.len());
        let id = page.id.clone();
        self.pages.insert(insert_idx, page);
        id
    }

    pub fn load_or_seed() -> Self {
        Self::load_from_path(&storage_path()).unwrap_or_else(Self::seed)
    }

    pub fn load_from_path(path: &Path) -> Option<Self> {
        let bytes = fs::read(path).ok()?;
        let mut data = serde_json::from_slice::<WorkspaceData>(&bytes).ok()?;
        if data.pages.is_empty() {
            return None;
        }
        if !data.pages.iter().any(|p| p.id == data.active_page_id) {
            data.active_page_id = data.pages[0].id.clone();
        }
        match &data.active_view {
            WorkspaceView::File { page_id }
                if !data.pages.iter().any(|p| p.id == *page_id) =>
            {
                data.active_view = WorkspaceView::File {
                    page_id: data.active_page_id.clone(),
                };
            }
            WorkspaceView::Directory {
                folder_id: Some(fid),
            } if !data.folders.iter().any(|f| f.id == *fid) => {
                data.active_view = WorkspaceView::Directory { folder_id: None };
            }
            _ => {}
        }
        Some(data)
    }

    pub fn save_to_path(&self, path: &Path) -> Result<(), SaveError> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_vec_pretty(self)?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, &json)?;
        fs::rename(&tmp, path)?;
        Ok(())
    }
}

pub fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| u64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

pub fn next_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(1);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{seq}", now_millis())
}

pub fn app_data_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("HOME") {
        let mut path = PathBuf::from(home);
        #[cfg(target_os = "macos")]
        {
            path.push("Library");
            path.push("Application Support");
            path.push("TypespaceGPUI");
        }
        #[cfg(not(target_os = "macos"))]
        {
            path.push(".config");
            path.push("typespace-gpui");
        }
        return path;
    }
    PathBuf::from(".")
}

pub fn storage_path() -> PathBuf {
    app_data_dir().join("workspace.json")
}

pub fn media_cache_dir() -> PathBuf {
    app_data_dir().join("media-cache")
}

/// Persist raw image bytes into local media storage and return the saved file path.
pub fn save_media_bytes(bytes: &[u8], extension: &str) -> Result<PathBuf, std::io::Error> {
    let dir = app_data_dir().join("media");
    fs::create_dir_all(&dir)?;
    let ext = extension.trim_start_matches('.').to_lowercase();
    let ext = if ext.is_empty() { "png" } else { ext.as_str() };
    let path = dir.join(format!("{}.{ext}", next_id("img")));
    fs::write(&path, bytes)?;
    Ok(path)
}

fn welcome_doc() -> Value {
    json!({
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": "A quiet native space for notes, checklists, and ideas — rendered on the GPU with " },
                    { "type": "text", "text": "GPUI", "marks": [{ "type": "bold" }] },
                    { "type": "text", "text": " and " },
                    { "type": "text", "text": "prosemirror-rs", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": ". Select any phrase to " },
                    { "type": "text", "text": "format", "marks": [{ "type": "bold" }] },
                    { "type": "text", "text": " it or " },
                    { "type": "text", "text": "highlight", "marks": [{ "type": "highlight" }] },
                    { "type": "text", "text": " key thoughts." }
                ]
            },
            {
                "type": "heading",
                "attrs": { "id": "h-try", "level": 2 },
                "content": [{ "type": "text", "text": "Try a few things" }]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [
                    { "type": "text", "text": "Type " },
                    { "type": "text", "text": "/", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " on a new line to insert a heading, callout, code block, or divider" }
                ]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [
                    { "type": "text", "text": "Press " },
                    { "type": "text", "text": "⌘K", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " to search notes — or type a new name to create one" }
                ]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [
                    { "type": "text", "text": "Select words and toggle " },
                    { "type": "text", "text": "⌘B", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " bold, " },
                    { "type": "text", "text": "⌘I", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " italic, " },
                    { "type": "text", "text": "⌘U", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " underline, or " },
                    { "type": "text", "text": "⌘E", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " code" }
                ]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [
                    { "type": "text", "text": "Click any checkbox to toggle it via a ProseMirror transaction (and " },
                    { "type": "text", "text": "⌘Z", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " to undo)" }
                ]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [
                    { "type": "text", "text": "Press " },
                    { "type": "text", "text": "⌘\\", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " to hide the sidebar and focus" }
                ]
            },
            {
                "type": "callout",
                "content": [
                    { "type": "text", "text": "Markdown shortcuts", "marks": [{ "type": "bold" }] },
                    { "type": "text", "text": " — Start a line with " },
                    { "type": "text", "text": "#", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " or " },
                    { "type": "text", "text": "##", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " for headings, " },
                    { "type": "text", "text": ">", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " for a quote, " },
                    { "type": "text", "text": "[]", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " for a checklist, " },
                    { "type": "text", "text": "---", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " for a divider, or " },
                    { "type": "text", "text": "```", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " for a code block." }
                ]
            },
            {
                "type": "blockquote",
                "content": [
                    {
                        "type": "text",
                        "text": "Good notes start messy — capture first, organize into folders whenever it clicks."
                    }
                ]
            },
            {
                "type": "horizontal_rule"
            },
            {
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": "Jump to " },
                    { "type": "text", "text": "Scratchpad", "marks": [{ "type": "bold" }] },
                    { "type": "text", "text": " in the sidebar to start writing, or delete this note anytime from its " },
                    { "type": "text", "text": "···", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " menu." }
                ]
            }
        ]
    })
}

fn project_brief_doc() -> Value {
    json!({
        "type": "doc",
        "content": [
            {
                "type": "heading",
                "attrs": { "id": "h-goals", "level": 1 },
                "content": [{ "type": "text", "text": "Goals & Milestones" }]
            },
            {
                "type": "paragraph",
                "content": [
                    { "type": "text", "text": "Keep specs, checklists, and links together in one place. Click any link like " },
                    {
                        "type": "text",
                        "text": "GPUI Docs",
                        "marks": [{ "type": "link", "attrs": { "href": "https://gpui.rs/" } }]
                    },
                    { "type": "text", "text": " to inspect or open it, or " },
                    { "type": "text", "text": "⌘+Click", "marks": [{ "type": "code" }] },
                    { "type": "text", "text": " to jump straight to it." }
                ]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": true },
                "content": [{ "type": "text", "text": "Share the exact ProseMirror JSON schema with the web app" }]
            },
            {
                "type": "checklist_item",
                "attrs": { "checked": false },
                "content": [{ "type": "text", "text": "Compare native GPUI memory & 120 FPS feel side-by-side" }]
            },
            {
                "type": "horizontal_rule"
            },
            {
                "type": "heading",
                "attrs": { "id": "h-snippet", "level": 2 },
                "content": [{ "type": "text", "text": "Quick Snippet" }]
            },
            {
                "type": "code_block",
                "attrs": { "language": "Rust" },
                "content": [
                    {
                        "type": "text",
                        "text": "// Copy any note as clean Markdown from its ··· menu\n// Press Tab inside code blocks to indent, or ⌘+Enter to exit"
                    }
                ]
            }
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::typespace_schema;
    use prosemirror_rs::EditorState;

    #[test]
    fn seed_pages_all_validate_against_prosemirror_schema() {
        let schema = typespace_schema();
        let data = WorkspaceData::seed();
        assert_eq!(data.pages.len(), 3);
        for page in &data.pages {
            let state = EditorState::new(schema.clone(), &page.doc, None)
                .unwrap_or_else(|e| panic!("seed page {} failed validation: {e}", page.id));
            assert!(state.doc().child_count() >= 1);
        }
    }

    #[test]
    fn workspace_mutations_create_duplicate_move_delete_and_restore() {
        let mut data = WorkspaceData::seed();
        let created_id = data
            .create_page(Some("fld-notes".into()), "Meeting Notes".into())
            .id
            .clone();
        assert_eq!(data.active_page_id, created_id);

        assert!(data.rename_page(&created_id, "Weekly Sync".into()));
        assert_eq!(data.active_page().unwrap().display_title(), "Weekly Sync");

        let dup_id = data.duplicate_page(&created_id).unwrap();
        assert!(data.move_page(&dup_id, None));
        assert_eq!(
            data.pages.iter().find(|p| p.id == dup_id).unwrap().folder_id,
            None
        );

        let (removed, idx, changed) = data.delete_page(&created_id).unwrap();
        assert!(changed);
        assert_ne!(data.active_page_id, created_id);

        let restored_id = data.restore_page(removed, idx);
        assert_eq!(restored_id, created_id);
        assert!(data.pages.iter().any(|p| p.id == created_id));
    }

    #[test]
    fn legacy_workspace_json_deserializes_with_default_version_and_workspace_id() {
        let legacy = json!({
            "folders": [
                { "id": "fld-1", "name": "Notes", "is_open": true, "sort_order": 0 }
            ],
            "pages": [
                {
                    "id": "page-1",
                    "folder_id": "fld-1",
                    "title": "Legacy Note",
                    "doc": empty_doc(),
                    "sort_order": 0,
                    "updated_at": 1700000000000u64
                }
            ],
            "active_page_id": "page-1",
            "theme": "light",
            "sidebar_open": true
        });
        let data: WorkspaceData =
            serde_json::from_value(legacy).expect("legacy workspace.json deserializes");
        assert_eq!(data.workspace_id, default_workspace_id());
        assert_eq!(data.pages[0].draft_version, 1);
        assert_eq!(data.pages[0].kind, FileKind::Note);
        assert_eq!(data.folders[0].sort_order, 0);
        assert_eq!(data.folders[0].parent_id, None);
        assert_eq!(
            data.active_view,
            WorkspaceView::File {
                page_id: "page-1".into()
            }
        );
        assert_eq!(data.directory_layout, DirectoryLayout::List);
    }

    #[test]
    fn workspace_view_and_directory_layout_roundtrip_and_filesystem_ops() {
        let mut data = WorkspaceData::seed();
        assert_eq!(FILE_TYPE_REGISTRY.len(), 1);
        assert_eq!(FileKind::Note.descriptor().icon, Icon::File);

        // Nested subfolder creation opens collapsed parent
        assert!(data.toggle_folder("fld-projects"));
        assert!(!data.folders.iter().find(|f| f.id == "fld-projects").unwrap().is_open);
        let specs_id = data.create_folder_in(Some("fld-projects".into())).id.clone();
        assert!(data.rename_folder(&specs_id, "Specs".into()));
        assert!(data.folders.iter().find(|f| f.id == "fld-projects").unwrap().is_open);

        let rfc_id = data.create_folder_in(Some(specs_id.clone())).id.clone();
        assert!(data.rename_folder(&rfc_id, "RFCs".into()));
        let brief_id = data
            .create_page(Some(rfc_id.clone()), "Filesystem Spec".into())
            .id
            .clone();

        // Ancestors & breadcrumbs
        let ancestor_ids: Vec<&str> = data
            .folder_ancestors(&rfc_id)
            .into_iter()
            .map(|f| f.id.as_str())
            .collect();
        assert_eq!(ancestor_ids, vec!["fld-projects", specs_id.as_str(), rfc_id.as_str()]);

        assert_eq!(
            data.breadcrumb_segments(),
            vec![
                BreadcrumbSegment::Root { label: "Workspace".into() },
                BreadcrumbSegment::Folder {
                    label: "Projects".into(),
                    folder_id: "fld-projects".into()
                },
                BreadcrumbSegment::Folder {
                    label: "Specs".into(),
                    folder_id: specs_id.clone()
                },
                BreadcrumbSegment::Folder {
                    label: "RFCs".into(),
                    folder_id: rfc_id.clone()
                },
                BreadcrumbSegment::File {
                    label: "Filesystem Spec".into(),
                    page_id: brief_id.clone()
                },
            ]
        );

        // Directory view breadcrumbs & children
        data.active_view = WorkspaceView::Directory {
            folder_id: Some(specs_id.clone()),
        };
        data.directory_layout = DirectoryLayout::Grid;
        assert_eq!(data.breadcrumb_segments().len(), 3);
        let (subfolders, pages) = data.directory_children(Some(&specs_id));
        assert_eq!(subfolders.len(), 1);
        assert_eq!(subfolders[0].id, rfc_id);
        assert!(pages.is_empty());

        // Roundtrip serialization preserves active_view & directory_layout
        let serialized = serde_json::to_value(&data).unwrap();
        let roundtripped: WorkspaceData = serde_json::from_value(serialized).unwrap();
        assert_eq!(roundtripped.active_view, data.active_view);
        assert_eq!(roundtripped.directory_layout, DirectoryLayout::Grid);

        // Cycle protection & valid folder move
        assert!(!data.can_move_folder_into("fld-projects", Some(&rfc_id)));
        assert!(!data.move_folder("fld-projects", Some(rfc_id.clone())));
        assert!(data.move_folder(&rfc_id, Some("fld-notes".into())));
        assert_eq!(
            data.folders.iter().find(|f| f.id == rfc_id).unwrap().parent_id,
            Some("fld-notes".into())
        );

        // Flatten sidebar tree respects collapsed state & depths
        assert!(data.toggle_folder(&rfc_id)); // collapse RFCs
        let flattened = data.flatten_sidebar_tree();
        assert!(flattened.iter().any(|entry| matches!(
            entry,
            SidebarTreeEntry::Folder { folder, depth: 1, has_children: true } if folder.id == rfc_id
        )));
        // Page inside collapsed RFCs must be hidden
        assert!(!flattened.iter().any(|entry| matches!(
            entry,
            SidebarTreeEntry::File { page, .. } if page.id == brief_id
        )));

        // Delete active directory switches view to its parent & reparents children
        let spec_note_id = data
            .create_page(Some(specs_id.clone()), "Spec Overview".into())
            .id
            .clone();
        let child_sub_id = data.create_folder_in(Some(specs_id.clone())).id.clone();
        data.active_view = WorkspaceView::Directory {
            folder_id: Some(specs_id.clone()),
        };
        assert!(data.delete_folder(&specs_id));
        assert_eq!(
            data.active_view,
            WorkspaceView::Directory {
                folder_id: Some("fld-projects".into())
            }
        );
        assert_eq!(
            data.folders.iter().find(|f| f.id == child_sub_id).unwrap().parent_id,
            Some("fld-projects".into())
        );
        assert_eq!(
            data.pages.iter().find(|p| p.id == spec_note_id).unwrap().folder_id,
            Some("fld-projects".into())
        );
    }

    #[test]
    fn filesystem_tree_helpers_guard_against_corrupt_cycles() {
        let mut data = WorkspaceData::seed();
        data.folders = vec![
            Folder {
                id: "f1".into(),
                parent_id: Some("f2".into()),
                name: "One".into(),
                is_open: true,
                sort_order: 0,
            },
            Folder {
                id: "f2".into(),
                parent_id: Some("f1".into()),
                name: "Two".into(),
                is_open: true,
                sort_order: 1024,
            },
        ];
        let ancestors = data.folder_ancestors("f1");
        assert_eq!(ancestors.len(), 2);
        let descendants = data.descendant_folder_ids("f1");
        assert!(descendants.contains("f2"));
        let tree = data.flatten_sidebar_tree();
        // Terminates cleanly without infinite recursion
        assert!(tree.len() <= data.folders.len() + data.pages.len());
    }

    fn assert_strict_sort_orders(data: &WorkspaceData) {
        for (idx, page) in data.pages.iter().enumerate() {
            assert_eq!(
                page.sort_order,
                (idx as i64) * SORT_ORDER_STEP,
                "page {} at index {idx} had unexpected sort_order {}",
                page.id,
                page.sort_order
            );
        }
    }

    fn page_ids_in(data: &WorkspaceData, folder_id: Option<&str>) -> Vec<String> {
        data.pages
            .iter()
            .filter(|p| p.folder_id.as_deref() == folder_id)
            .map(|p| p.id.clone())
            .collect()
    }

    #[test]
    fn reorder_page_within_root_handles_before_after_and_noops() {
        let mut data = WorkspaceData::seed();
        let r2 = data.create_page(None, "Root 2".into()).id.clone();
        let r3 = data.create_page(None, "Root 3".into()).id.clone();
        assert_eq!(
            page_ids_in(&data, None),
            vec!["page-3".to_owned(), r2.clone(), r3.clone()]
        );

        // Move last root page before first root page
        assert!(data.reorder_page(&r3, "page-3", DropPosition::Before));
        assert_eq!(
            page_ids_in(&data, None),
            vec![r3.clone(), "page-3".to_owned(), r2.clone()]
        );
        assert_strict_sort_orders(&data);

        // Move first root page after second root page
        assert!(data.reorder_page(&r3, "page-3", DropPosition::After));
        assert_eq!(
            page_ids_in(&data, None),
            vec!["page-3".to_owned(), r3.clone(), r2.clone()]
        );
        assert_strict_sort_orders(&data);

        // No-ops: self-drop, already immediately before/after, unknown IDs
        assert!(!data.reorder_page(&r3, &r3, DropPosition::Before));
        assert!(!data.reorder_page("page-3", &r3, DropPosition::Before));
        assert!(!data.reorder_page(&r3, "page-3", DropPosition::After));
        assert!(!data.reorder_page("missing", "page-3", DropPosition::Before));
        assert!(!data.reorder_page("page-3", "missing", DropPosition::After));
        assert_strict_sort_orders(&data);
    }

    #[test]
    fn reorder_page_within_folder_handles_interleaved_storage_and_preserves_other_groups() {
        let mut data = WorkspaceData::seed();
        let n2 = data
            .create_page(Some("fld-notes".into()), "Notes 2".into())
            .id
            .clone();
        let n3 = data
            .create_page(Some("fld-notes".into()), "Notes 3".into())
            .id
            .clone();
        assert_eq!(
            page_ids_in(&data, Some("fld-notes")),
            vec!["page-1".to_owned(), n2.clone(), n3.clone()]
        );

        // Dropping page-1 before n2 is visually a no-op even though page-2/page-3 sit between them
        assert!(!data.reorder_page("page-1", &n2, DropPosition::Before));

        // Move n3 before page-1 inside fld-notes
        assert!(data.reorder_page(&n3, "page-1", DropPosition::Before));
        assert_eq!(
            page_ids_in(&data, Some("fld-notes")),
            vec![n3.clone(), "page-1".to_owned(), n2.clone()]
        );
        assert_eq!(
            page_ids_in(&data, Some("fld-projects")),
            vec!["page-2".to_owned()]
        );
        assert_eq!(page_ids_in(&data, None), vec!["page-3".to_owned()]);
        assert_strict_sort_orders(&data);

        // Move n3 after n2 inside fld-notes
        assert!(data.reorder_page(&n3, &n2, DropPosition::After));
        assert_eq!(
            page_ids_in(&data, Some("fld-notes")),
            vec!["page-1".to_owned(), n2.clone(), n3.clone()]
        );
        assert_strict_sort_orders(&data);
    }

    #[test]
    fn reorder_page_moves_across_folders_and_back_to_root_at_specific_index() {
        let mut data = WorkspaceData::seed();
        let p2_extra = data
            .create_page(Some("fld-projects".into()), "Projects 2".into())
            .id
            .clone();
        let r2 = data.create_page(None, "Root 2".into()).id.clone();

        // Collapse fld-projects before dropping page-1 into it at a specific position
        assert!(data.toggle_folder("fld-projects"));
        assert!(!data.folders.iter().find(|f| f.id == "fld-projects").unwrap().is_open);

        // Drop page-1 (from fld-notes) right between page-2 and p2_extra in fld-projects
        assert!(data.reorder_page("page-1", &p2_extra, DropPosition::Before));
        assert_eq!(
            data.pages.iter().find(|p| p.id == "page-1").unwrap().folder_id,
            Some("fld-projects".to_owned())
        );
        assert!(data.folders.iter().find(|f| f.id == "fld-projects").unwrap().is_open);
        assert_eq!(
            page_ids_in(&data, Some("fld-projects")),
            vec!["page-2".to_owned(), "page-1".to_owned(), p2_extra.clone()]
        );
        assert!(page_ids_in(&data, Some("fld-notes")).is_empty());
        assert_strict_sort_orders(&data);

        // Move page-1 back to root specifically before r2 (index 1 in root)
        assert!(data.reorder_page("page-1", &r2, DropPosition::Before));
        assert_eq!(
            data.pages.iter().find(|p| p.id == "page-1").unwrap().folder_id,
            None
        );
        assert_eq!(
            page_ids_in(&data, None),
            vec!["page-3".to_owned(), "page-1".to_owned(), r2.clone()]
        );
        assert_strict_sort_orders(&data);

        // Move page-2 back to root specifically before page-3 (index 0 in root)
        assert!(data.reorder_page("page-2", "page-3", DropPosition::Before));
        assert_eq!(
            page_ids_in(&data, None),
            vec![
                "page-2".to_owned(),
                "page-3".to_owned(),
                "page-1".to_owned(),
                r2
            ]
        );
        assert_strict_sort_orders(&data);
    }

    #[test]
    fn move_page_opens_collapsed_folder_and_root_drop_moves_to_end() {
        let mut data = WorkspaceData::seed();
        let r2 = data.create_page(None, "Root 2".into()).id.clone();

        // Collapse fld-projects, then drop root page-3 onto fld-projects header
        assert!(data.toggle_folder("fld-projects"));
        assert!(data.move_page("page-3", Some("fld-projects".into())));
        assert!(data.folders.iter().find(|f| f.id == "fld-projects").unwrap().is_open);
        assert_eq!(
            page_ids_in(&data, Some("fld-projects")),
            vec!["page-2".to_owned(), "page-3".to_owned()]
        );
        assert_strict_sort_orders(&data);

        // Re-dropping into the same already-open folder or nonexistent folder is a no-op
        assert!(!data.move_page("page-3", Some("fld-projects".into())));
        assert!(!data.move_page("page-3", Some("fld-missing".into())));

        // Dropping folder page onto root area moves it to the end of root
        assert!(data.move_page_to_root_end("page-3"));
        assert_eq!(
            page_ids_in(&data, None),
            vec![r2.clone(), "page-3".to_owned()]
        );
        assert_strict_sort_orders(&data);

        // Dropping a non-last root page onto root drop zone moves it to the end of root
        assert!(data.move_page_to_root_end(&r2));
        assert_eq!(
            page_ids_in(&data, None),
            vec!["page-3".to_owned(), r2.clone()]
        );
        assert_strict_sort_orders(&data);

        // Dropping the last root page onto root drop zone is a no-op
        assert!(!data.move_page_to_root_end(&r2));
    }
}
