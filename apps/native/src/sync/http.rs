use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::SyncConfig;
use crate::sync::http_transport::HttpClient;
use crate::sync::{
    PageVersion, SyncError, SyncLoadResult, SyncSaveOutcome, VersionConflict, WorkspaceSync,
    decode_json, ensure_status,
};
use crate::workspace::{
    DirectoryLayout, FileKind, Folder, Page, SORT_ORDER_STEP, WorkspaceData, WorkspaceView,
    next_id, now_millis,
};
use typespace_ui::ThemeMode;

#[derive(Clone, Debug)]
struct SyncedFolderEntry {
    parent_id: Option<String>,
    name: String,
    is_open: bool,
    sort_order: i64,
}

#[derive(Clone, Debug)]
struct SyncedPageEntry {
    title: String,
    folder_id: Option<String>,
    sort_order: i64,
    version: i64,
    doc_json: String,
}

#[derive(Default)]
struct SyncState {
    folders: HashMap<String, SyncedFolderEntry>,
    pages: HashMap<String, SyncedPageEntry>,
    deleted_pages: HashMap<String, SyncedPageEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TreeResponse {
    folders: Vec<FolderDto>,
    pages: Vec<PageSummaryDto>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FolderDto {
    id: String,
    #[serde(default)]
    parent_id: Option<String>,
    name: String,
    sort_order: i64,
    is_open: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageSummaryDto {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageDetailDto {
    id: String,
    folder_id: Option<String>,
    #[serde(default)]
    kind: FileKind,
    title: String,
    sort_order: i64,
    draft_version: i64,
    draft_doc: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateFolderRequest {
    id: String,
    workspace_id: String,
    parent_id: Option<String>,
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateFolderRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_id: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sort_order: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreatePageRequest {
    id: String,
    workspace_id: String,
    folder_id: Option<String>,
    kind: FileKind,
    title: String,
    sort_order: i64,
    draft_doc: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SavePageRequest {
    expected_version: i64,
    folder_id: Option<String>,
    title: String,
    sort_order: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    draft_doc: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavePageResponse {
    id: String,
    draft_version: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestorePageResponse {
    folder_id: Option<String>,
    title: String,
    sort_order: i64,
    draft_version: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionConflictDto {
    page_id: String,
    expected_version: i64,
    server_version: i64,
    server_doc: Value,
}

struct PageSyncProgress {
    newly_created: HashSet<String>,
    restored_ids: HashSet<String>,
    updated_versions: Vec<PageVersion>,
}

pub struct HttpSync {
    base_url: String,
    workspace_id: String,
    client_id: String,
    http: HttpClient,
    local_path: PathBuf,
    state: Mutex<SyncState>,
}

impl HttpSync {
    pub fn new(config: SyncConfig, local_path: PathBuf) -> Self {
        let client_id = next_id("native");
        Self::with_client_id(config, local_path, client_id)
    }

    pub fn with_client_id(config: SyncConfig, local_path: PathBuf, client_id: String) -> Self {
        let base_url = config
            .normalized_api_url()
            .unwrap_or_default()
            .to_owned();
        let http = HttpClient::new(config.api_token.clone(), Some(client_id.clone()));
        Self {
            base_url,
            workspace_id: config.workspace_id,
            client_id,
            http,
            local_path,
            state: Mutex::new(SyncState::default()),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    fn fetch_remote_workspace(
        &self,
        state: &mut SyncState,
        local_fallback: Option<&WorkspaceData>,
    ) -> Result<Option<WorkspaceData>, SyncError> {
        let tree_resp = self
            .http
            .get(&self.url(&format!("/api/workspaces/{}/tree", self.workspace_id)))?;
        let tree: TreeResponse = decode_json(&tree_resp, &[200], "invalid tree response")?;

        let mut page_records = Vec::with_capacity(tree.pages.len());
        for meta in &tree.pages {
            let page_resp = self.http.get(&self.url(&format!("/api/pages/{}", meta.id)))?;
            let detail: PageDetailDto = decode_json(&page_resp, &[200], "invalid page detail")?;
            page_records.push(detail);
        }

        let mut folders = Vec::with_capacity(tree.folders.len());
        let mut next_folders = HashMap::with_capacity(tree.folders.len());
        for folder in tree.folders {
            next_folders.insert(
                folder.id.clone(),
                SyncedFolderEntry {
                    parent_id: folder.parent_id.clone(),
                    name: folder.name.clone(),
                    is_open: folder.is_open,
                    sort_order: folder.sort_order,
                },
            );
            folders.push(Folder {
                id: folder.id,
                parent_id: folder.parent_id,
                name: folder.name,
                is_open: folder.is_open,
                sort_order: folder.sort_order,
            });
        }

        if page_records.is_empty() {
            state.folders = next_folders;
            state.pages.clear();
            state.deleted_pages.clear();
            return Ok(None);
        }

        let now = now_millis();
        let mut pages = Vec::with_capacity(page_records.len());
        let mut next_pages = HashMap::with_capacity(page_records.len());
        for record in page_records {
            let doc_json = serialize_doc_json(&record.draft_doc);
            next_pages.insert(
                record.id.clone(),
                SyncedPageEntry {
                    title: record.title.clone(),
                    folder_id: record.folder_id.clone(),
                    sort_order: record.sort_order,
                    version: record.draft_version,
                    doc_json,
                },
            );
            pages.push(Page {
                id: record.id,
                folder_id: record.folder_id,
                kind: record.kind,
                title: record.title,
                doc: record.draft_doc,
                sort_order: record.sort_order,
                draft_version: record.draft_version,
                updated_at: now,
            });
        }

        state.folders = next_folders;
        state.pages = next_pages;
        state.deleted_pages.clear();

        let preferred_active = local_fallback.map(|d| d.active_page_id.as_str());
        let active_page_id = preferred_active
            .filter(|id| pages.iter().any(|p| p.id == *id))
            .map(str::to_owned)
            .unwrap_or_else(|| pages[0].id.clone());

        let active_view = local_fallback
            .map(|d| d.active_view.clone())
            .filter(|view| match view {
                WorkspaceView::Directory { folder_id: None } => true,
                WorkspaceView::Directory {
                    folder_id: Some(fid),
                } => folders.iter().any(|f| f.id == *fid),
                WorkspaceView::File { page_id } => pages.iter().any(|p| p.id == *page_id),
            })
            .unwrap_or_else(|| WorkspaceView::File {
                page_id: active_page_id.clone(),
            });

        let data = WorkspaceData {
            workspace_id: self.workspace_id.clone(),
            folders,
            pages,
            active_page_id,
            active_view,
            directory_layout: local_fallback.map_or(DirectoryLayout::List, |d| d.directory_layout),
            theme: local_fallback.map_or(ThemeMode::Light, |d| d.theme),
            sidebar_open: local_fallback.map_or(true, |d| d.sidebar_open),
        };
        let _ = data.save_to_path(&self.local_path);
        Ok(Some(data))
    }

    fn reconcile_folders(
        &self,
        state: &mut SyncState,
        snapshot: &WorkspaceData,
    ) -> Result<(), SyncError> {
        let target_ids: HashSet<&str> = snapshot.folders.iter().map(|f| f.id.as_str()).collect();
        let removed_ids: Vec<String> = state
            .folders
            .keys()
            .filter(|id| !target_ids.contains(id.as_str()))
            .cloned()
            .collect();

        for folder_id in removed_ids {
            let resp = self
                .http
                .delete(&self.url(&format!("/api/folders/{folder_id}")))?;
            ensure_status(&resp, &[200, 204, 404])?;
            let deleted_parent = state
                .folders
                .remove(&folder_id)
                .and_then(|entry| entry.parent_id)
                .filter(|pid| pid != &folder_id);
            for entry in state.folders.values_mut() {
                if entry.parent_id.as_deref() == Some(folder_id.as_str()) {
                    entry.parent_id = deleted_parent.clone();
                }
            }
            for entry in state.pages.values_mut() {
                if entry.folder_id.as_deref() == Some(folder_id.as_str()) {
                    entry.folder_id = deleted_parent.clone();
                }
            }
        }

        let existing_orders: HashMap<String, i64> = state
            .folders
            .iter()
            .map(|(id, entry)| (id.clone(), entry.sort_order))
            .collect();
        let ordered_ids: Vec<String> = snapshot.folders.iter().map(|f| f.id.clone()).collect();
        let target_orders = compute_minimal_sort_orders(&ordered_ids, &existing_orders);

        // Create/update folders in parent-first topological order so nested child folders
        // never fail foreign-key constraints on the server.
        for folder in topological_folder_order(&snapshot.folders) {
            let safe_name = non_empty_folder_name(&folder.name);
            let target_sort = *target_orders.get(&folder.id).unwrap_or(&0);
            let synced_sort = match state.folders.get(&folder.id).cloned() {
                None => {
                    let create_resp = self.http.post_json(
                        &self.url("/api/folders"),
                        &CreateFolderRequest {
                            id: folder.id.clone(),
                            workspace_id: self.workspace_id.clone(),
                            parent_id: folder.parent_id.clone(),
                            name: safe_name,
                        },
                    )?;
                    let created: FolderDto =
                        decode_json(&create_resp, &[200, 201], "invalid folder create")?;

                    let parent_differs = created.parent_id != folder.parent_id;
                    let needs_patch =
                        !folder.is_open || created.sort_order != target_sort || parent_differs;
                    if needs_patch {
                        let patch_resp = self.http.patch_json(
                            &self.url(&format!("/api/folders/{}", folder.id)),
                            &UpdateFolderRequest {
                                name: None,
                                parent_id: parent_differs.then(|| folder.parent_id.clone()),
                                is_open: Some(folder.is_open),
                                sort_order: Some(target_sort),
                            },
                        )?;
                        ensure_status(&patch_resp, &[200])?;
                    }
                    Some(if needs_patch {
                        target_sort
                    } else {
                        created.sort_order
                    })
                }
                Some(prev)
                    if prev.name != folder.name
                        || prev.parent_id != folder.parent_id
                        || prev.is_open != folder.is_open
                        || prev.sort_order != target_sort =>
                {
                    let parent_changed = prev.parent_id != folder.parent_id;
                    let patch_resp = self.http.patch_json(
                        &self.url(&format!("/api/folders/{}", folder.id)),
                        &UpdateFolderRequest {
                            name: Some(safe_name),
                            parent_id: parent_changed.then(|| folder.parent_id.clone()),
                            is_open: Some(folder.is_open),
                            sort_order: Some(target_sort),
                        },
                    )?;
                    ensure_status(&patch_resp, &[200])?;
                    Some(target_sort)
                }
                Some(_) => None,
            };

            if let Some(sort_order) = synced_sort {
                state.folders.insert(
                    folder.id.clone(),
                    SyncedFolderEntry {
                        parent_id: folder.parent_id.clone(),
                        name: folder.name.clone(),
                        is_open: folder.is_open,
                        sort_order,
                    },
                );
            }
        }

        Ok(())
    }

    fn save_page_request(
        &self,
        page_id: &str,
        req: &SavePageRequest,
    ) -> Result<Result<SavePageResponse, VersionConflict>, SyncError> {
        let resp = self
            .http
            .patch_json(&self.url(&format!("/api/pages/{page_id}")), req)?;
        match resp.status {
            200 => Ok(Ok(decode_json(&resp, &[200], "invalid page save response")?)),
            409 => {
                let conflict: VersionConflictDto =
                    decode_json(&resp, &[409], "invalid 409 conflict body")?;
                Ok(Err(VersionConflict {
                    page_id: conflict.page_id,
                    expected_version: conflict.expected_version,
                    server_version: conflict.server_version,
                    server_doc: conflict.server_doc,
                }))
            }
            _ => Err(SyncError::HttpStatus {
                status: resp.status,
                body: resp.body_text(),
            }),
        }
    }

    fn delete_removed_pages(
        &self,
        state: &mut SyncState,
        target_ids: &HashSet<&str>,
    ) -> Result<(), SyncError> {
        let removed_ids: Vec<String> = state
            .pages
            .keys()
            .filter(|id| !target_ids.contains(id.as_str()))
            .cloned()
            .collect();

        for removed_id in removed_ids {
            let resp = self
                .http
                .delete(&self.url(&format!("/api/pages/{removed_id}")))?;
            ensure_status(&resp, &[200, 204, 404])?;
            if let Some(prev) = state.pages.remove(&removed_id)
                && resp.status != 404
            {
                state.deleted_pages.insert(removed_id, prev);
            }
        }
        Ok(())
    }

    fn create_or_restore_pages(
        &self,
        state: &mut SyncState,
        snapshot: &WorkspaceData,
        target_orders: &HashMap<String, i64>,
    ) -> Result<PageSyncProgress, SyncError> {
        let mut progress = PageSyncProgress {
            newly_created: HashSet::new(),
            restored_ids: HashSet::new(),
            updated_versions: Vec::new(),
        };

        for page in &snapshot.pages {
            if state.pages.contains_key(&page.id) {
                continue;
            }
            let target_sort = *target_orders.get(&page.id).unwrap_or(&0);

            if let Some(prev_deleted) = state.deleted_pages.get(&page.id).cloned() {
                let restore_resp = self
                    .http
                    .post_empty(&self.url(&format!("/api/pages/{}/restore", page.id)))?;
                let restored: RestorePageResponse =
                    decode_json(&restore_resp, &[200], "invalid page restore")?;
                state.deleted_pages.remove(&page.id);
                state.pages.insert(
                    page.id.clone(),
                    SyncedPageEntry {
                        title: restored.title,
                        folder_id: restored.folder_id,
                        sort_order: restored.sort_order,
                        version: restored.draft_version,
                        doc_json: prev_deleted.doc_json,
                    },
                );
                progress.restored_ids.insert(page.id.clone());
                progress.updated_versions.push(PageVersion {
                    page_id: page.id.clone(),
                    draft_version: restored.draft_version,
                });
                continue;
            }

            let create_resp = self.http.post_json(
                &self.url("/api/pages"),
                &CreatePageRequest {
                    id: page.id.clone(),
                    workspace_id: self.workspace_id.clone(),
                    folder_id: page.folder_id.clone(),
                    kind: page.kind,
                    title: page.title.clone(),
                    sort_order: target_sort,
                    draft_doc: page.doc.clone(),
                },
            )?;
            let created: PageDetailDto =
                decode_json(&create_resp, &[200, 201], "invalid page create")?;
            state.pages.insert(
                page.id.clone(),
                SyncedPageEntry {
                    title: created.title,
                    folder_id: created.folder_id,
                    sort_order: created.sort_order,
                    version: created.draft_version,
                    doc_json: serialize_doc_json(&created.draft_doc),
                },
            );
            progress.newly_created.insert(page.id.clone());
            progress.updated_versions.push(PageVersion {
                page_id: page.id.clone(),
                draft_version: created.draft_version,
            });
        }

        Ok(progress)
    }

    fn sync_page_entry(
        &self,
        state: &mut SyncState,
        page: &Page,
        expected_version: i64,
        sort_order: i64,
        page_doc_json: String,
        include_doc: bool,
    ) -> Result<Result<SavePageResponse, VersionConflict>, SyncError> {
        let save_req = SavePageRequest {
            expected_version,
            folder_id: page.folder_id.clone(),
            title: page.title.clone(),
            sort_order,
            draft_doc: include_doc.then(|| page.doc.clone()),
        };
        let result = self.save_page_request(&page.id, &save_req)?;
        if let Ok(ref saved) = result {
            state.pages.insert(
                page.id.clone(),
                SyncedPageEntry {
                    title: page.title.clone(),
                    folder_id: page.folder_id.clone(),
                    sort_order,
                    version: saved.draft_version,
                    doc_json: page_doc_json,
                },
            );
        }
        Ok(result)
    }
}

impl WorkspaceSync for HttpSync {
    fn is_remote(&self) -> bool {
        true
    }

    fn client_id(&self) -> Option<&str> {
        Some(&self.client_id)
    }

    fn load(&self) -> Result<SyncLoadResult, SyncError> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let local_fallback = WorkspaceData::load_from_path(&self.local_path);

        match self.fetch_remote_workspace(&mut state, local_fallback.as_ref()) {
            Ok(Some(data)) => Ok(SyncLoadResult {
                data,
                from_remote: true,
            }),
            Ok(None) | Err(_) => {
                let mut data = local_fallback.unwrap_or_else(WorkspaceData::seed);
                data.workspace_id = self.workspace_id.clone();
                Ok(SyncLoadResult {
                    data,
                    from_remote: false,
                })
            }
        }
    }

    fn force_reload(&self) -> Result<Option<WorkspaceData>, SyncError> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let local_fallback = WorkspaceData::load_from_path(&self.local_path);
        self.fetch_remote_workspace(&mut state, local_fallback.as_ref())
    }

    fn save(
        &self,
        snapshot: &WorkspaceData,
        active_page_id: &str,
    ) -> Result<SyncSaveOutcome, SyncError> {
        // Always persist local crash buffer before remote reconciliation.
        let _ = snapshot.save_to_path(&self.local_path);

        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        self.reconcile_folders(&mut state, snapshot)?;

        // 1. Delete removed pages (soft-delete on server, tracked in deleted_pages for Undo).
        let target_ids: HashSet<&str> = snapshot.pages.iter().map(|p| p.id.as_str()).collect();
        self.delete_removed_pages(&mut state, &target_ids)?;

        // 2. Compute minimal sort orders across current + restored pages.
        let mut existing_orders: HashMap<String, i64> = state
            .pages
            .iter()
            .map(|(id, entry)| (id.clone(), entry.sort_order))
            .collect();
        for (id, entry) in &state.deleted_pages {
            if target_ids.contains(id.as_str()) {
                existing_orders.insert(id.clone(), entry.sort_order);
            }
        }
        let ordered_page_ids: Vec<String> = snapshot.pages.iter().map(|p| p.id.clone()).collect();
        let target_orders = compute_minimal_sort_orders(&ordered_page_ids, &existing_orders);

        // 3. Create or restore missing pages.
        let mut progress = self.create_or_restore_pages(&mut state, snapshot, &target_orders)?;

        // 4. Patch non-active pages whose metadata, sort order, or content changed.
        for page in &snapshot.pages {
            if page.id == active_page_id || progress.newly_created.contains(&page.id) {
                continue;
            }
            let Some(prev) = state.pages.get(&page.id).cloned() else {
                continue;
            };
            let target_sort = *target_orders.get(&page.id).unwrap_or(&prev.sort_order);
            let page_doc_json = serialize_doc_json(&page.doc);
            let doc_changed = prev.doc_json != page_doc_json;

            if !doc_changed
                && prev.title == page.title
                && prev.folder_id == page.folder_id
                && prev.sort_order == target_sort
            {
                continue;
            }

            match self.sync_page_entry(
                &mut state,
                page,
                prev.version,
                target_sort,
                page_doc_json,
                doc_changed,
            )? {
                Ok(saved) => progress.updated_versions.push(PageVersion {
                    page_id: saved.id,
                    draft_version: saved.draft_version,
                }),
                Err(conflict) => return Ok(SyncSaveOutcome::Conflict(conflict)),
            }
        }

        // 5. Save the active page (unless just created with identical state or completely unchanged).
        let Some(active_page) = snapshot.pages.iter().find(|p| p.id == active_page_id) else {
            return Ok(SyncSaveOutcome::LocalSaved);
        };
        let active_sort = *target_orders.get(&active_page.id).unwrap_or(&0);
        let active_doc_json = serialize_doc_json(&active_page.doc);

        if progress.newly_created.contains(&active_page.id) {
            let version = state
                .pages
                .get(&active_page.id)
                .map_or(1, |entry| entry.version);
            return Ok(SyncSaveOutcome::Synced {
                page_id: active_page.id.clone(),
                draft_version: version,
                updated_versions: progress.updated_versions,
            });
        }

        let is_restored = progress.restored_ids.contains(&active_page.id);
        if let Some(prev) = state.pages.get(&active_page.id)
            && !is_restored
            && prev.doc_json == active_doc_json
            && prev.title == active_page.title
            && prev.folder_id == active_page.folder_id
            && prev.sort_order == active_sort
            && prev.version == active_page.draft_version
        {
            return Ok(SyncSaveOutcome::Synced {
                page_id: active_page.id.clone(),
                draft_version: prev.version,
                updated_versions: progress.updated_versions,
            });
        }

        let expected_version = if is_restored {
            state
                .pages
                .get(&active_page.id)
                .map_or(active_page.draft_version, |e| e.version)
        } else {
            active_page.draft_version
        };

        match self.sync_page_entry(
            &mut state,
            active_page,
            expected_version,
            active_sort,
            active_doc_json,
            true,
        )? {
            Ok(saved) => Ok(SyncSaveOutcome::Synced {
                page_id: saved.id,
                draft_version: saved.draft_version,
                updated_versions: progress.updated_versions,
            }),
            Err(conflict) => Ok(SyncSaveOutcome::Conflict(conflict)),
        }
    }
}

/// Port of `computeMinimalSortOrders` from `apps/web/src/services/workspace-sync.ts`:
/// preserves existing sort orders when possible, assigns midpoints for newly inserted or
/// single-moved items using `SORT_ORDER_STEP = 1024`, and falls back to clean reindexing
/// only when adjacent gaps collapse.
pub fn compute_minimal_sort_orders(
    ordered_ids: &[String],
    existing_orders: &HashMap<String, i64>,
) -> HashMap<String, i64> {
    let present_ids: Vec<&str> = ordered_ids
        .iter()
        .map(String::as_str)
        .filter(|id| existing_orders.contains_key(*id))
        .collect();

    if is_strictly_increasing(&present_ids, existing_orders)
        && let Some(placed) = assign_missing_orders(ordered_ids, existing_orders)
    {
        return placed;
    }

    if let Some(single_moved) = find_single_moved_item(&present_ids, existing_orders) {
        let mut without_moved = existing_orders.clone();
        without_moved.remove(single_moved);
        if let Some(placed) = assign_missing_orders(ordered_ids, &without_moved) {
            return placed;
        }
    }

    ordered_ids
        .iter()
        .enumerate()
        .map(|(index, id)| (id.clone(), (index as i64) * SORT_ORDER_STEP))
        .collect()
}

fn is_strictly_increasing(ids: &[&str], orders: &HashMap<String, i64>) -> bool {
    ids.windows(2).all(|pair| {
        match (orders.get(pair[0]), orders.get(pair[1])) {
            (Some(prev), Some(curr)) => prev < curr,
            _ => false,
        }
    })
}

fn find_single_moved_item<'a>(
    present_ids: &[&'a str],
    orders: &HashMap<String, i64>,
) -> Option<&'a str> {
    if present_ids.len() <= 1 {
        return None;
    }
    present_ids.iter().copied().find(|&candidate| {
        let without: Vec<&str> = present_ids
            .iter()
            .copied()
            .filter(|&other| other != candidate)
            .collect();
        is_strictly_increasing(&without, orders)
    })
}

fn assign_missing_orders(
    ordered_ids: &[String],
    anchored_orders: &HashMap<String, i64>,
) -> Option<HashMap<String, i64>> {
    let mut result = HashMap::with_capacity(ordered_ids.len());
    for id in ordered_ids {
        if let Some(&existing) = anchored_orders.get(id) {
            result.insert(id.clone(), existing);
        }
    }

    for (index, id) in ordered_ids.iter().enumerate() {
        if anchored_orders.contains_key(id) {
            continue;
        }
        let prev_order = ordered_ids[..index]
            .iter()
            .rev()
            .find_map(|prior| result.get(prior).copied());
        let next_order = ordered_ids[index + 1..]
            .iter()
            .find_map(|following| result.get(following).copied());
        let computed = compute_order_between(prev_order, next_order)?;
        result.insert(id.clone(), computed);
    }

    let id_refs: Vec<&str> = ordered_ids.iter().map(String::as_str).collect();
    if is_strictly_increasing(&id_refs, &result) {
        Some(result)
    } else {
        None
    }
}

fn compute_order_between(prev: Option<i64>, next: Option<i64>) -> Option<i64> {
    match (prev, next) {
        (None, None) => Some(0),
        (None, Some(n)) => Some(n - SORT_ORDER_STEP),
        (Some(p), None) => Some(p + SORT_ORDER_STEP),
        (Some(p), Some(n)) if n - p > 1 => Some((p + n).div_euclid(2)),
        _ => None,
    }
}

fn topological_folder_order(folders: &[Folder]) -> Vec<&Folder> {
    let by_id: HashMap<&str, &Folder> = folders.iter().map(|f| (f.id.as_str(), f)).collect();
    let mut visited: HashSet<&str> = HashSet::with_capacity(folders.len());
    let mut visiting: HashSet<&str> = HashSet::new();
    let mut ordered: Vec<&Folder> = Vec::with_capacity(folders.len());

    fn visit<'a>(
        folder: &'a Folder,
        by_id: &HashMap<&str, &'a Folder>,
        visited: &mut HashSet<&'a str>,
        visiting: &mut HashSet<&'a str>,
        ordered: &mut Vec<&'a Folder>,
    ) {
        let id = folder.id.as_str();
        if visited.contains(id) || !visiting.insert(id) {
            return;
        }
        if let Some(parent_id) = folder.parent_id.as_deref()
            && let Some(&parent) = by_id.get(parent_id)
        {
            visit(parent, by_id, visited, visiting, ordered);
        }
        visiting.remove(id);
        if visited.insert(id) {
            ordered.push(folder);
        }
    }

    for folder in folders {
        visit(folder, &by_id, &mut visited, &mut visiting, &mut ordered);
    }
    ordered
}

fn non_empty_folder_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "Untitled".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn serialize_doc_json(doc: &Value) -> String {
    serde_json::to_string(doc).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::Arc;

    use serde_json::json;

    use crate::schema::empty_doc;
    use crate::sync::test_util::{
        MockHttpServer, json_http_response, spawn_mock_http_server, temp_test_dir,
    };

    fn temp_workspace_path(tag: &str) -> PathBuf {
        temp_test_dir(&format!("http-sync-{tag}")).join("workspace.json")
    }

    struct MockServerState {
        folders: HashMap<String, Value>,
        pages: HashMap<String, Value>,
        deleted_pages: HashMap<String, Value>,
        requests: Vec<(String, String)>,
        force_conflict_on_page: Option<String>,
    }

    fn spawn_mock_api(
        initial_state: MockServerState,
    ) -> (MockHttpServer, Arc<Mutex<MockServerState>>) {
        let state = Arc::new(Mutex::new(initial_state));
        let st = Arc::clone(&state);
        let server = spawn_mock_http_server(move |req| {
            let body_json: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            let (status, resp_body) = handle_mock_request(&st, &req.method, &req.path, body_json);
            json_http_response(status, &resp_body)
        });
        (server, state)
    }

    fn handle_mock_request(
        state_arc: &Arc<Mutex<MockServerState>>,
        method: &str,
        path: &str,
        body: Value,
    ) -> (u16, Value) {
        let mut st = state_arc.lock().unwrap();
        st.requests.push((method.to_owned(), path.to_owned()));

        if method == "GET" && path.ends_with("/tree") {
            let mut folders: Vec<Value> = st.folders.values().cloned().collect();
            folders.sort_by_key(|f| f["sortOrder"].as_i64().unwrap_or(0));
            let mut pages: Vec<Value> = st
                .pages
                .values()
                .map(|p| {
                    json!({
                        "id": p["id"],
                        "workspaceId": p["workspaceId"],
                        "folderId": p["folderId"],
                        "title": p["title"],
                        "sortOrder": p["sortOrder"],
                        "draftVersion": p["draftVersion"],
                        "updatedAt": p["updatedAt"],
                    })
                })
                .collect();
            pages.sort_by_key(|p| p["sortOrder"].as_i64().unwrap_or(0));
            return (200, json!({ "folders": folders, "pages": pages }));
        }

        if method == "GET"
            && let Some(id) = path.strip_prefix("/api/pages/")
        {
            return match st.pages.get(id) {
                Some(page) => (200, page.clone()),
                None => (404, json!({ "_tag": "PageNotFoundError", "pageId": id })),
            };
        }

        if method == "POST" && path == "/api/folders" {
            let id = body["id"].as_str().unwrap_or("fld-new").to_owned();
            let parent_id = body.get("parentId").cloned().unwrap_or(Value::Null);
            if let Some(pid) = parent_id.as_str()
                && !st.folders.contains_key(pid)
            {
                return (
                    400,
                    json!({ "error": format!("missing parent folder {pid}") }),
                );
            }
            let folder = json!({
                "id": id,
                "workspaceId": body["workspaceId"],
                "parentId": parent_id,
                "name": body["name"],
                "sortOrder": 0,
                "isOpen": true,
                "updatedAt": "2026-01-01T00:00:00Z"
            });
            st.folders.insert(id, folder.clone());
            return (201, folder);
        }

        if method == "PATCH"
            && let Some(id) = path.strip_prefix("/api/folders/")
        {
            if let Some(parent_val) = body.get("parentId")
                && let Some(pid) = parent_val.as_str()
                && !st.folders.contains_key(pid)
            {
                return (
                    400,
                    json!({ "error": format!("missing parent folder {pid}") }),
                );
            }
            if let Some(folder) = st.folders.get_mut(id) {
                if let Some(name) = body.get("name") {
                    folder["name"] = name.clone();
                }
                if let Some(parent_id) = body.get("parentId") {
                    folder["parentId"] = parent_id.clone();
                }
                if let Some(is_open) = body.get("isOpen") {
                    folder["isOpen"] = is_open.clone();
                }
                if let Some(sort_order) = body.get("sortOrder") {
                    folder["sortOrder"] = sort_order.clone();
                }
                return (200, folder.clone());
            }
            return (404, json!({ "_tag": "FolderNotFoundError", "folderId": id }));
        }

        if method == "DELETE"
            && let Some(id) = path.strip_prefix("/api/folders/")
        {
            let deleted_parent = st
                .folders
                .remove(id)
                .and_then(|f| f.get("parentId").cloned())
                .unwrap_or(Value::Null);
            for folder in st.folders.values_mut() {
                if folder["parentId"].as_str() == Some(id) {
                    folder["parentId"] = deleted_parent.clone();
                }
            }
            for page in st.pages.values_mut() {
                if page["folderId"].as_str() == Some(id) {
                    page["folderId"] = deleted_parent.clone();
                }
            }
            return (200, json!({ "id": id, "deletedAt": "2026-01-01T00:00:00Z" }));
        }

        if method == "POST" && path == "/api/pages" {
            let id = body["id"].as_str().unwrap_or("page-new").to_owned();
            let page = json!({
                "id": id,
                "workspaceId": body["workspaceId"],
                "folderId": body["folderId"],
                "kind": body.get("kind").cloned().unwrap_or(json!("note")),
                "title": body.get("title").cloned().unwrap_or(json!("")),
                "sortOrder": body.get("sortOrder").cloned().unwrap_or(json!(0)),
                "draftVersion": 1,
                "updatedAt": "2026-01-01T00:00:00Z",
                "draftDoc": body.get("draftDoc").cloned().unwrap_or_else(empty_doc),
                "plainText": ""
            });
            st.pages.insert(id, page.clone());
            return (201, page);
        }

        if method == "POST"
            && let Some(rest) = path.strip_prefix("/api/pages/")
            && let Some(id) = rest.strip_suffix("/restore")
        {
            if let Some(page) = st.deleted_pages.remove(id) {
                st.pages.insert(id.to_owned(), page.clone());
                return (
                    200,
                    json!({
                        "id": page["id"],
                        "workspaceId": page["workspaceId"],
                        "folderId": page["folderId"],
                        "title": page["title"],
                        "sortOrder": page["sortOrder"],
                        "draftVersion": page["draftVersion"],
                        "updatedAt": page["updatedAt"],
                    }),
                );
            }
            return (404, json!({ "_tag": "PageNotFoundError", "pageId": id }));
        }

        if method == "PATCH"
            && let Some(id) = path.strip_prefix("/api/pages/")
        {
            let force_conflict = st.force_conflict_on_page.as_deref() == Some(id);
            if let Some(page) = st.pages.get_mut(id) {
                let server_version = page["draftVersion"].as_i64().unwrap_or(1);
                let expected = body["expectedVersion"].as_i64().unwrap_or(-1);
                if force_conflict || expected != server_version {
                    return (
                        409,
                        json!({
                            "_tag": "VersionConflictError",
                            "pageId": id,
                            "expectedVersion": expected,
                            "serverVersion": server_version,
                            "serverDoc": page["draftDoc"],
                        }),
                    );
                }
                if let Some(title) = body.get("title") {
                    page["title"] = title.clone();
                }
                if let Some(folder_id) = body.get("folderId") {
                    page["folderId"] = folder_id.clone();
                }
                if let Some(sort_order) = body.get("sortOrder") {
                    page["sortOrder"] = sort_order.clone();
                }
                if let Some(doc) = body.get("draftDoc") {
                    page["draftDoc"] = doc.clone();
                }
                let next_ver = server_version + 1;
                page["draftVersion"] = json!(next_ver);
                return (
                    200,
                    json!({
                        "id": id,
                        "draftVersion": next_ver,
                        "updatedAt": "2026-01-01T00:00:01Z"
                    }),
                );
            }
            return (404, json!({ "_tag": "PageNotFoundError", "pageId": id }));
        }

        if method == "DELETE"
            && let Some(id) = path.strip_prefix("/api/pages/")
        {
            if let Some(removed) = st.pages.remove(id) {
                st.deleted_pages.insert(id.to_owned(), removed);
                return (200, json!({ "id": id, "deletedAt": "2026-01-01T00:00:00Z" }));
            }
            return (404, json!({ "_tag": "PageNotFoundError", "pageId": id }));
        }

        (404, json!({ "error": "not found" }))
    }

    #[test]
    fn compute_minimal_sort_orders_inserts_midpoint_and_handles_single_move() {
        let mut existing = HashMap::new();
        existing.insert("a".to_owned(), 0);
        existing.insert("b".to_owned(), 1024);
        existing.insert("c".to_owned(), 2048);

        // Insert "x" between "a" and "b"
        let orders = compute_minimal_sort_orders(
            &["a".into(), "x".into(), "b".into(), "c".into()],
            &existing,
        );
        assert_eq!(orders["a"], 0);
        assert_eq!(orders["x"], 512);
        assert_eq!(orders["b"], 1024);
        assert_eq!(orders["c"], 2048);

        // Move "c" to front: only "c" changes to -1024
        let moved = compute_minimal_sort_orders(
            &["c".into(), "a".into(), "b".into()],
            &existing,
        );
        assert_eq!(moved["c"], -1024);
        assert_eq!(moved["a"], 0);
        assert_eq!(moved["b"], 1024);

        // Reversed 3+ items cannot be fixed by a single move -> falls back to clean reindex
        let reindexed = compute_minimal_sort_orders(
            &["c".into(), "b".into(), "a".into()],
            &existing,
        );
        assert_eq!(reindexed["c"], 0);
        assert_eq!(reindexed["b"], 1024);
        assert_eq!(reindexed["a"], 2048);

        // Tight gap between two anchors with multiple collapsed slots falls back to clean reindex
        let mut tight = HashMap::new();
        tight.insert("a".to_owned(), 0);
        tight.insert("b".to_owned(), 1);
        tight.insert("c".to_owned(), 2);
        let tight_reindexed = compute_minimal_sort_orders(
            &["a".into(), "x".into(), "b".into(), "y".into(), "c".into()],
            &tight,
        );
        assert_eq!(tight_reindexed["a"], 0);
        assert_eq!(tight_reindexed["x"], 1024);
        assert_eq!(tight_reindexed["b"], 2048);
        assert_eq!(tight_reindexed["y"], 3072);
        assert_eq!(tight_reindexed["c"], 4096);
    }

    #[test]
    fn http_sync_reconciles_crud_delete_undo_restore_and_409_conflict() {
        let mut pages = HashMap::new();
        pages.insert(
            "p1".to_owned(),
            json!({
                "id": "p1",
                "workspaceId": "ws-1",
                "folderId": "f1",
                "title": "Initial",
                "sortOrder": 0,
                "draftVersion": 1,
                "updatedAt": "2026-01-01T00:00:00Z",
                "draftDoc": empty_doc(),
                "plainText": ""
            }),
        );
        let mut folders = HashMap::new();
        folders.insert(
            "f1".to_owned(),
            json!({
                "id": "f1",
                "workspaceId": "ws-1",
                "parentId": Value::Null,
                "name": "Notes",
                "sortOrder": 0,
                "isOpen": true,
                "updatedAt": "2026-01-01T00:00:00Z"
            }),
        );

        let (server, server_state) = spawn_mock_api(MockServerState {
            folders,
            pages,
            deleted_pages: HashMap::new(),
            requests: Vec::new(),
            force_conflict_on_page: None,
        });

        let local_path = temp_workspace_path("crud");
        let cfg = SyncConfig {
            api_url: Some(server.base_url.clone()),
            api_token: None,
            workspace_id: "ws-1".into(),
        };
        let sync = HttpSync::with_client_id(cfg, local_path.clone(), "native-test".into());

        // 1. Load from server
        let loaded = sync.load().unwrap();
        assert!(loaded.from_remote);
        assert_eq!(loaded.data.pages.len(), 1);
        assert_eq!(loaded.data.pages[0].title, "Initial");
        assert_eq!(loaded.data.pages[0].draft_version, 1);

        // 2. Edit active page + add second page + save
        let mut ws = loaded.data;
        ws.pages[0].title = "Updated".into();
        ws.pages.push(Page {
            id: "p2".into(),
            folder_id: None,
            kind: FileKind::Note,
            title: "Second".into(),
            doc: empty_doc(),
            sort_order: 1024,
            draft_version: 1,
            updated_at: now_millis(),
        });
        let outcome = sync.save(&ws, "p1").unwrap();
        match outcome {
            SyncSaveOutcome::Synced {
                page_id,
                draft_version,
                updated_versions,
            } => {
                assert_eq!(page_id, "p1");
                assert_eq!(draft_version, 2);
                assert!(updated_versions.iter().any(|v| v.page_id == "p2" && v.draft_version == 1));
            }
            other => panic!("expected Synced, got {other:?}"),
        }
        ws.pages[0].draft_version = 2;

        // 3. Delete p2, save (soft delete), then restore p2 via Undo, save (POST /restore)
        let removed_p2 = ws.pages.remove(1);
        let _ = sync.save(&ws, "p1").unwrap();
        assert!(server_state.lock().unwrap().deleted_pages.contains_key("p2"));

        ws.pages.push(removed_p2);
        let _ = sync.save(&ws, "p1").unwrap();
        {
            let st = server_state.lock().unwrap();
            assert!(st.pages.contains_key("p2"));
            assert!(st.requests.iter().any(|(m, p)| m == "POST" && p == "/api/pages/p2/restore"));
        }

        // 4. Simulate stale expectedVersion -> 409 VersionConflictError
        ws.pages[0].title = "Stale Edit".into();
        ws.pages[0].draft_version = 1; // Server is on version 2
        let conflict_outcome = sync.save(&ws, "p1").unwrap();
        match conflict_outcome {
            SyncSaveOutcome::Conflict(conflict) => {
                assert_eq!(conflict.page_id, "p1");
                assert_eq!(conflict.expected_version, 1);
                assert_eq!(conflict.server_version, 2);
            }
            other => panic!("expected Conflict, got {other:?}"),
        }

        drop(server);
        if let Some(parent) = local_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn http_sync_falls_back_to_local_cache_when_empty_or_offline_and_reconciles_folders() {
        let (server, server_state) = spawn_mock_api(MockServerState {
            folders: HashMap::new(),
            pages: HashMap::new(),
            deleted_pages: HashMap::new(),
            requests: Vec::new(),
            force_conflict_on_page: None,
        });

        let local_path = temp_workspace_path("folders");
        let mut seed = WorkspaceData::seed();
        seed.workspace_id = "ws-empty".into();
        seed.save_to_path(&local_path).unwrap();

        let cfg = SyncConfig {
            api_url: Some(server.base_url.clone()),
            api_token: None,
            workspace_id: "ws-empty".into(),
        };
        let sync = HttpSync::with_client_id(cfg, local_path.clone(), "native-test".into());

        // Server has 0 pages -> falls back to local workspace data cleanly
        let loaded = sync.load().unwrap();
        assert!(!loaded.from_remote);
        assert_eq!(loaded.data.pages.len(), 3);

        // Saving seeds folders and pages onto the server
        let mut ws = loaded.data;
        let _ = sync.save(&ws, &ws.active_page_id).unwrap();
        {
            let st = server_state.lock().unwrap();
            assert_eq!(st.folders.len(), 2);
            assert_eq!(st.pages.len(), 3);
        }

        // Rename & collapse first folder, delete second folder
        ws.folders[0].name = "Renamed Notes".into();
        ws.folders[0].is_open = false;
        let removed_folder_id = ws.folders.remove(1).id;
        for p in &mut ws.pages {
            if p.folder_id.as_deref() == Some(removed_folder_id.as_str()) {
                p.folder_id = None;
            }
        }
        let _ = sync.save(&ws, &ws.active_page_id).unwrap();
        {
            let st = server_state.lock().unwrap();
            assert_eq!(st.folders.len(), 1);
            assert_eq!(st.folders["fld-notes"]["name"], "Renamed Notes");
            assert_eq!(st.folders["fld-notes"]["isOpen"], false);
            assert!(
                st.requests
                    .iter()
                    .any(|(m, p)| m == "DELETE" && p == &format!("/api/folders/{removed_folder_id}"))
            );
        }

        drop(server);
        if let Some(parent) = local_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn http_sync_reconciles_nested_folders_topologically_reparents_on_delete_and_preserves_file_kind() {
        let (server, server_state) = spawn_mock_api(MockServerState {
            folders: HashMap::new(),
            pages: HashMap::new(),
            deleted_pages: HashMap::new(),
            requests: Vec::new(),
            force_conflict_on_page: None,
        });

        let local_path = temp_workspace_path("nested-folders");
        let cfg = SyncConfig {
            api_url: Some(server.base_url.clone()),
            api_token: None,
            workspace_id: "ws-nested".into(),
        };
        let sync = HttpSync::with_client_id(cfg, local_path.clone(), "native-nested".into());

        // Intentionally place child folders BEFORE their parents to prove topological POST ordering.
        let mut ws = WorkspaceData {
            workspace_id: "ws-nested".into(),
            folders: vec![
                Folder {
                    id: "fld-c".into(),
                    parent_id: Some("fld-b".into()),
                    name: "RFCs".into(),
                    is_open: true,
                    sort_order: 0,
                },
                Folder {
                    id: "fld-b".into(),
                    parent_id: Some("fld-a".into()),
                    name: "Architecture".into(),
                    is_open: true,
                    sort_order: 1024,
                },
                Folder {
                    id: "fld-a".into(),
                    parent_id: None,
                    name: "Engineering".into(),
                    is_open: true,
                    sort_order: 2048,
                },
            ],
            pages: vec![Page {
                id: "page-b".into(),
                folder_id: Some("fld-b".into()),
                kind: FileKind::Note,
                title: "Design Note".into(),
                doc: empty_doc(),
                sort_order: 0,
                draft_version: 1,
                updated_at: now_millis(),
            }],
            active_page_id: "page-b".into(),
            active_view: WorkspaceView::File {
                page_id: "page-b".into(),
            },
            directory_layout: DirectoryLayout::List,
            theme: ThemeMode::Light,
            sidebar_open: true,
        };

        // 1. Initial sync creates fld-a -> fld-b -> fld-c without FK errors and persists page.kind
        let outcome = sync.save(&ws, "page-b").unwrap();
        assert!(matches!(outcome, SyncSaveOutcome::Synced { .. }));
        {
            let st = server_state.lock().unwrap();
            assert_eq!(st.folders["fld-a"]["parentId"], Value::Null);
            assert_eq!(st.folders["fld-b"]["parentId"], json!("fld-a"));
            assert_eq!(st.folders["fld-c"]["parentId"], json!("fld-b"));
            assert_eq!(st.pages["page-b"]["kind"], json!("note"));
        }

        // 2. Move fld-c back to root (parentId: null) and verify server receives explicit null
        assert!(ws.move_folder("fld-c", None));
        let _ = sync.save(&ws, "page-b").unwrap();
        {
            let st = server_state.lock().unwrap();
            assert_eq!(st.folders["fld-c"]["parentId"], Value::Null);
        }

        // 3. Move fld-c back under fld-b, then delete fld-b -> child folder fld-c & page-b reparent to fld-a
        assert!(ws.move_folder("fld-c", Some("fld-b".into())));
        let _ = sync.save(&ws, "page-b").unwrap();
        assert!(ws.delete_folder("fld-b"));
        let _ = sync.save(&ws, "page-b").unwrap();
        {
            let st = server_state.lock().unwrap();
            assert!(!st.folders.contains_key("fld-b"));
            assert_eq!(st.folders["fld-c"]["parentId"], json!("fld-a"));
            assert_eq!(st.pages["page-b"]["folderId"], json!("fld-a"));
        }

        // 4. Reload from remote preserves nested parent_id and page.kind
        let reloaded = sync.force_reload().unwrap().expect("remote workspace present");
        assert_eq!(
            reloaded
                .folders
                .iter()
                .find(|f| f.id == "fld-c")
                .unwrap()
                .parent_id,
            Some("fld-a".into())
        );
        assert_eq!(reloaded.pages[0].kind, FileKind::Note);

        drop(server);
        if let Some(parent) = local_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }
}
