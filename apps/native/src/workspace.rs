use std::error::Error;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::default_workspace_id;
use crate::schema::empty_doc;
use crate::theme::ThemeMode;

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

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub is_open: bool,
    pub sort_order: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Page {
    pub id: String,
    pub folder_id: Option<String>,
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
            "Untitled"
        } else {
            self.title.as_str()
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WorkspaceData {
    #[serde(default = "default_workspace_id")]
    pub workspace_id: String,
    pub folders: Vec<Folder>,
    pub pages: Vec<Page>,
    pub active_page_id: String,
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
                    name: "Notes".into(),
                    is_open: true,
                    sort_order: 0,
                },
                Folder {
                    id: "fld-projects".into(),
                    name: "Projects".into(),
                    is_open: true,
                    sort_order: 1024,
                },
            ],
            pages: vec![
                Page {
                    id: "page-1".into(),
                    folder_id: Some("fld-notes".into()),
                    title: "Welcome to Typespace".into(),
                    doc: welcome_doc(),
                    sort_order: 0,
                    draft_version: 1,
                    updated_at: now,
                },
                Page {
                    id: "page-2".into(),
                    folder_id: Some("fld-projects".into()),
                    title: "Project Brief".into(),
                    doc: project_brief_doc(),
                    sort_order: 1024,
                    draft_version: 1,
                    updated_at: now,
                },
                Page {
                    id: "page-3".into(),
                    folder_id: None,
                    title: "Scratchpad".into(),
                    doc: empty_doc(),
                    sort_order: 2048,
                    draft_version: 1,
                    updated_at: now,
                },
            ],
            active_page_id: "page-1".into(),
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

    pub fn toggle_folder(&mut self, folder_id: &str) -> bool {
        if let Some(folder) = self.folders.iter_mut().find(|f| f.id == folder_id) {
            folder.is_open = !folder.is_open;
            return true;
        }
        false
    }

    pub fn create_folder(&mut self) -> &Folder {
        let count = self.folders.len() + 1;
        let next_order = self
            .folders
            .iter()
            .map(|f| f.sort_order)
            .max()
            .map_or(0, |m| m + 1024);
        self.folders.push(Folder {
            id: next_id("fld"),
            name: format!("Folder {count}"),
            is_open: true,
            sort_order: next_order,
        });
        self.folders.last().expect("folder just pushed")
    }

    pub fn create_page(&mut self, folder_id: Option<String>, title: String) -> &Page {
        if let Some(fid) = &folder_id
            && let Some(folder) = self.folders.iter_mut().find(|f| &f.id == fid)
        {
            folder.is_open = true;
        }
        let next_order = self
            .pages
            .iter()
            .map(|p| p.sort_order)
            .max()
            .map_or(0, |m| m + 1024);
        let page = Page {
            id: next_id("page"),
            folder_id,
            title,
            doc: empty_doc(),
            sort_order: next_order,
            draft_version: 1,
            updated_at: now_millis(),
        };
        self.active_page_id = page.id.clone();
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
        let next_order = self
            .pages
            .iter()
            .map(|p| p.sort_order)
            .max()
            .map_or(0, |m| m + 1024);
        let copy = Page {
            id: next_id("page"),
            folder_id: orig.folder_id,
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

    pub fn move_page(&mut self, page_id: &str, folder_id: Option<String>) -> bool {
        if let Some(page) = self.pages.iter_mut().find(|p| p.id == page_id) {
            page.folder_id = folder_id;
            page.updated_at = now_millis();
            return true;
        }
        false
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

/// Copy a local image file into app media storage if it has a supported image extension.
pub fn import_media_file(source: &Path) -> Result<Option<(PathBuf, String)>, std::io::Error> {
    let ext = source
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_lowercase)
        .unwrap_or_default();
    if !matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tiff" | "tif"
    ) {
        return Ok(None);
    }
    let bytes = fs::read(source)?;
    let saved = save_media_bytes(&bytes, &ext)?;
    let caption = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned();
    Ok(Some((saved, caption)))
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
        assert_eq!(data.folders[0].sort_order, 0);
    }
}
