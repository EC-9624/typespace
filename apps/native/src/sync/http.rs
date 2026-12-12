use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::SyncConfig;
use crate::sync::http_transport::HttpClient;
use crate::sync::{
    PageVersion, SyncError, SyncLoadResult, SyncSaveOutcome, VersionConflict, WorkspaceSync,
};
use typespace_ui::ThemeMode;
use crate::workspace::{Folder, Page, WorkspaceData, next_id, now_millis};

pub const SORT_ORDER_STEP: i64 = 1024;

#[derive(Clone, Debug)]
struct SyncedFolderEntry {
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
    #[allow(dead_code)]
    workspace_id: String,
    #[allow(dead_code)]
    parent_id: Option<String>,
    name: String,
    sort_order: i64,
    is_open: bool,
    #[allow(dead_code)]
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageSummaryDto {
    id: String,
    #[allow(dead_code)]
    workspace_id: String,
    #[allow(dead_code)]
    folder_id: Option<String>,
    #[allow(dead_code)]
    title: String,
    #[allow(dead_code)]
    sort_order: i64,
    #[allow(dead_code)]
    draft_version: i64,
    #[allow(dead_code)]
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageDetailDto {
    id: String,
    #[allow(dead_code)]
    workspace_id: String,
    folder_id: Option<String>,
    title: String,
    sort_order: i64,
    draft_version: i64,
    #[allow(dead_code)]
    updated_at: String,
    draft_doc: Value,
    #[allow(dead_code)]
    plain_text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateFolderRequest {
    id: String,
    workspace_id: String,
    name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateFolderRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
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
    #[allow(dead_code)]
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestorePageResponse {
    #[allow(dead_code)]
    id: String,
    #[allow(dead_code)]
    workspace_id: String,
    folder_id: Option<String>,
    title: String,
    sort_order: i64,
    draft_version: i64,
    #[allow(dead_code)]
    updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VersionConflictDto {
    #[serde(rename = "_tag")]
    #[allow(dead_code)]
    tag: Option<String>,
    page_id: String,
    expected_version: i64,
    server_version: i64,
    server_doc: Value,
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
        if tree_resp.status != 200 {
            return Err(SyncError::HttpStatus {
                status: tree_resp.status,
                body: tree_resp.body_text(),
            });
        }
        let tree: TreeResponse = tree_resp
            .json()
            .map_err(|err| SyncError::Decode(format!("invalid tree response: {err}")))?;

        let mut page_records = Vec::with_capacity(tree.pages.len());
        for meta in &tree.pages {
            let page_resp = self.http.get(&self.url(&format!("/api/pages/{}", meta.id)))?;
            if page_resp.status != 200 {
                return Err(SyncError::HttpStatus {
                    status: page_resp.status,
                    body: page_resp.body_text(),
                });
            }
            let detail: PageDetailDto = page_resp
                .json()
                .map_err(|err| SyncError::Decode(format!("invalid page detail: {err}")))?;
            page_records.push(detail);
        }

        if page_records.is_empty() {
            state.folders.clear();
            for folder in &tree.folders {
                state.folders.insert(
                    folder.id.clone(),
                    SyncedFolderEntry {
                        name: folder.name.clone(),
                        is_open: folder.is_open,
                        sort_order: folder.sort_order,
                    },
                );
            }
            state.pages.clear();
            state.deleted_pages.clear();
            return Ok(None);
        }

        let mut folders = Vec::with_capacity(tree.folders.len());
        let mut next_folders = HashMap::with_capacity(tree.folders.len());
        for folder in tree.folders {
            next_folders.insert(
                folder.id.clone(),
                SyncedFolderEntry {
                    name: folder.name.clone(),
                    is_open: folder.is_open,
                    sort_order: folder.sort_order,
                },
            );
            folders.push(Folder {
                id: folder.id,
                name: folder.name,
                is_open: folder.is_open,
                sort_order: folder.sort_order,
            });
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

        let data = WorkspaceData {
            workspace_id: self.workspace_id.clone(),
            folders,
            pages,
            active_page_id,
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
            if resp.status == 200 || resp.status == 204 || resp.status == 404 {
                state.folders.remove(&folder_id);
                for entry in state.pages.values_mut() {
                    if entry.folder_id.as_deref() == Some(folder_id.as_str()) {
                        entry.folder_id = None;
                    }
                }
            } else {
                return Err(SyncError::HttpStatus {
                    status: resp.status,
                    body: resp.body_text(),
                });
            }
        }

        let existing_orders: HashMap<String, i64> = state
            .folders
            .iter()
            .map(|(id, entry)| (id.clone(), entry.sort_order))
            .collect();
        let ordered_ids: Vec<String> = snapshot.folders.iter().map(|f| f.id.clone()).collect();
        let target_orders = compute_minimal_sort_orders(&ordered_ids, &existing_orders);

        for folder in &snapshot.folders {
            let safe_name = non_empty_folder_name(&folder.name);
            let target_sort = *target_orders.get(&folder.id).unwrap_or(&0);
            let prev = state.folders.get(&folder.id).cloned();

            let Some(prev) = prev else {
                let create_resp = self.http.post_json(
                    &self.url("/api/folders"),
                    &CreateFolderRequest {
                        id: folder.id.clone(),
                        workspace_id: self.workspace_id.clone(),
                        name: safe_name,
                    },
                )?;
                if create_resp.status != 201 && create_resp.status != 200 {
                    return Err(SyncError::HttpStatus {
                        status: create_resp.status,
                        body: create_resp.body_text(),
                    });
                }
                let created: FolderDto = create_resp
                    .json()
                    .map_err(|err| SyncError::Decode(format!("invalid folder create: {err}")))?;

                let needs_patch = !folder.is_open || created.sort_order != target_sort;
                if needs_patch {
                    let patch_resp = self.http.patch_json(
                        &self.url(&format!("/api/folders/{}", folder.id)),
                        &UpdateFolderRequest {
                            name: None,
                            is_open: Some(folder.is_open),
                            sort_order: Some(target_sort),
                        },
                    )?;
                    if patch_resp.status != 200 {
                        return Err(SyncError::HttpStatus {
                            status: patch_resp.status,
                            body: patch_resp.body_text(),
                        });
                    }
                }

                state.folders.insert(
                    folder.id.clone(),
                    SyncedFolderEntry {
                        name: folder.name.clone(),
                        is_open: folder.is_open,
                        sort_order: if needs_patch {
                            target_sort
                        } else {
                            created.sort_order
                        },
                    },
                );
                continue;
            };

            if prev.name != folder.name
                || prev.is_open != folder.is_open
                || prev.sort_order != target_sort
            {
                let patch_resp = self.http.patch_json(
                    &self.url(&format!("/api/folders/{}", folder.id)),
                    &UpdateFolderRequest {
                        name: Some(safe_name),
                        is_open: Some(folder.is_open),
                        sort_order: Some(target_sort),
                    },
                )?;
                if patch_resp.status != 200 {
                    return Err(SyncError::HttpStatus {
                        status: patch_resp.status,
                        body: patch_resp.body_text(),
                    });
                }
                state.folders.insert(
                    folder.id.clone(),
                    SyncedFolderEntry {
                        name: folder.name.clone(),
                        is_open: folder.is_open,
                        sort_order: target_sort,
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
        if resp.status == 200 {
            let saved: SavePageResponse = resp
                .json()
                .map_err(|err| SyncError::Decode(format!("invalid page save response: {err}")))?;
            return Ok(Ok(saved));
        }
        if resp.status == 409 {
            let conflict: VersionConflictDto = resp
                .json()
                .map_err(|err| SyncError::Decode(format!("invalid 409 conflict body: {err}")))?;
            return Ok(Err(VersionConflict {
                page_id: conflict.page_id,
                expected_version: conflict.expected_version,
                server_version: conflict.server_version,
                server_doc: conflict.server_doc,
            }));
        }
        Err(SyncError::HttpStatus {
            status: resp.status,
            body: resp.body_text(),
        })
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
            if resp.status == 200 || resp.status == 204 {
                if let Some(prev) = state.pages.remove(&removed_id) {
                    state.deleted_pages.insert(removed_id, prev);
                }
            } else if resp.status == 404 {
                state.pages.remove(&removed_id);
            } else {
                return Err(SyncError::HttpStatus {
                    status: resp.status,
                    body: resp.body_text(),
                });
            }
        }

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
        let mut newly_created = HashSet::new();
        let mut restored_ids = HashSet::new();
        let mut updated_versions = Vec::new();

        for page in &snapshot.pages {
            if state.pages.contains_key(&page.id) {
                continue;
            }
            let target_sort = *target_orders.get(&page.id).unwrap_or(&0);

            if let Some(prev_deleted) = state.deleted_pages.get(&page.id).cloned() {
                let restore_resp = self
                    .http
                    .post_empty(&self.url(&format!("/api/pages/{}/restore", page.id)))?;
                if restore_resp.status != 200 {
                    return Err(SyncError::HttpStatus {
                        status: restore_resp.status,
                        body: restore_resp.body_text(),
                    });
                }
                let restored: RestorePageResponse = restore_resp
                    .json()
                    .map_err(|err| SyncError::Decode(format!("invalid page restore: {err}")))?;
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
                restored_ids.insert(page.id.clone());
                updated_versions.push(PageVersion {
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
                    title: page.title.clone(),
                    sort_order: target_sort,
                    draft_doc: page.doc.clone(),
                },
            )?;
            if create_resp.status != 201 && create_resp.status != 200 {
                return Err(SyncError::HttpStatus {
                    status: create_resp.status,
                    body: create_resp.body_text(),
                });
            }
            let created: PageDetailDto = create_resp
                .json()
                .map_err(|err| SyncError::Decode(format!("invalid page create: {err}")))?;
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
            newly_created.insert(page.id.clone());
            updated_versions.push(PageVersion {
                page_id: page.id.clone(),
                draft_version: created.draft_version,
            });
        }

        // 4. Patch non-active pages whose metadata, sort order, or content changed.
        for page in &snapshot.pages {
            if page.id == active_page_id || newly_created.contains(&page.id) {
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

            let save_req = SavePageRequest {
                expected_version: prev.version,
                folder_id: page.folder_id.clone(),
                title: page.title.clone(),
                sort_order: target_sort,
                draft_doc: doc_changed.then(|| page.doc.clone()),
            };

            match self.save_page_request(&page.id, &save_req)? {
                Ok(saved) => {
                    state.pages.insert(
                        page.id.clone(),
                        SyncedPageEntry {
                            title: page.title.clone(),
                            folder_id: page.folder_id.clone(),
                            sort_order: target_sort,
                            version: saved.draft_version,
                            doc_json: page_doc_json,
                        },
                    );
                    updated_versions.push(PageVersion {
                        page_id: saved.id,
                        draft_version: saved.draft_version,
                    });
                }
                Err(conflict) => return Ok(SyncSaveOutcome::Conflict(conflict)),
            }
        }

        // 5. Save the active page (unless just created with identical state or completely unchanged).
        let Some(active_page) = snapshot.pages.iter().find(|p| p.id == active_page_id) else {
            return Ok(SyncSaveOutcome::LocalSaved);
        };

        let active_sort = *target_orders.get(&active_page.id).unwrap_or(&0);
        let active_doc_json = serialize_doc_json(&active_page.doc);

        if newly_created.contains(&active_page.id) {
            let version = state
                .pages
                .get(&active_page.id)
                .map_or(1, |entry| entry.version);
            return Ok(SyncSaveOutcome::Synced {
                page_id: active_page.id.clone(),
                draft_version: version,
                updated_versions,
            });
        }

        if let Some(prev) = state.pages.get(&active_page.id)
            && !restored_ids.contains(&active_page.id)
            && prev.doc_json == active_doc_json
            && prev.title == active_page.title
            && prev.folder_id == active_page.folder_id
            && prev.sort_order == active_sort
            && prev.version == active_page.draft_version
        {
            return Ok(SyncSaveOutcome::Synced {
                page_id: active_page.id.clone(),
                draft_version: prev.version,
                updated_versions,
            });
        }

        let expected_version = if restored_ids.contains(&active_page.id) {
            state
                .pages
                .get(&active_page.id)
                .map_or(active_page.draft_version, |e| e.version)
        } else {
            active_page.draft_version
        };

        let save_req = SavePageRequest {
            expected_version,
            folder_id: active_page.folder_id.clone(),
            title: active_page.title.clone(),
            sort_order: active_sort,
            draft_doc: Some(active_page.doc.clone()),
        };

        match self.save_page_request(&active_page.id, &save_req)? {
            Ok(saved) => {
                state.pages.insert(
                    active_page.id.clone(),
                    SyncedPageEntry {
                        title: active_page.title.clone(),
                        folder_id: active_page.folder_id.clone(),
                        sort_order: active_sort,
                        version: saved.draft_version,
                        doc_json: active_doc_json,
                    },
                );
                Ok(SyncSaveOutcome::Synced {
                    page_id: saved.id,
                    draft_version: saved.draft_version,
                    updated_versions,
                })
            }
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
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::thread;
    use std::time::{SystemTime, UNIX_EPOCH};

    use serde_json::json;

    use crate::schema::empty_doc;

    fn temp_workspace_path(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir()
            .join(format!("typespace-http-sync-{tag}-{nanos}"))
            .join("workspace.json")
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
    ) -> (String, Arc<Mutex<MockServerState>>, Arc<AtomicBool>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock api");
        listener.set_nonblocking(true).expect("set nonblocking");
        let port = listener.local_addr().expect("addr").port();
        let state = Arc::new(Mutex::new(initial_state));
        let stop = Arc::new(AtomicBool::new(false));

        let st = Arc::clone(&state);
        let stop_flag = Arc::clone(&stop);

        thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let mut reader = BufReader::new(stream.try_clone().expect("clone"));
                        let mut req_line = String::new();
                        if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                            continue;
                        }
                        let mut parts = req_line.split_whitespace();
                        let method = parts.next().unwrap_or("").to_owned();
                        let path = parts.next().unwrap_or("").to_owned();
                        let mut content_len = 0usize;
                        loop {
                            let mut line = String::new();
                            if reader.read_line(&mut line).unwrap_or(0) == 0
                                || line == "\r\n"
                                || line == "\n"
                            {
                                break;
                            }
                            if line.to_ascii_lowercase().starts_with("content-length:") {
                                content_len = line
                                    .split_once(':')
                                    .map(|(_, v)| v.trim().parse().unwrap_or(0))
                                    .unwrap_or(0);
                            }
                        }
                        let mut body_bytes = vec![0u8; content_len];
                        if content_len > 0 {
                            let _ = reader.read_exact(&mut body_bytes);
                        }
                        let body_json: Value =
                            serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);

                        let (status, resp_body) = handle_mock_request(&st, &method, &path, body_json);
                        let payload = serde_json::to_vec(&resp_body).unwrap();
                        let resp = format!(
                            "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            payload.len()
                        );
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.write_all(&payload);
                        let _ = stream.flush();
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        (format!("http://127.0.0.1:{port}"), state, stop)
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
            let folder = json!({
                "id": id,
                "workspaceId": body["workspaceId"],
                "parentId": Value::Null,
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
            if let Some(folder) = st.folders.get_mut(id) {
                if let Some(name) = body.get("name") {
                    folder["name"] = name.clone();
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
            st.folders.remove(id);
            return (200, json!({ "id": id, "deletedAt": "2026-01-01T00:00:00Z" }));
        }

        if method == "POST" && path == "/api/pages" {
            let id = body["id"].as_str().unwrap_or("page-new").to_owned();
            let page = json!({
                "id": id,
                "workspaceId": body["workspaceId"],
                "folderId": body["folderId"],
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

        let (base_url, server_state, stop) = spawn_mock_api(MockServerState {
            folders,
            pages,
            deleted_pages: HashMap::new(),
            requests: Vec::new(),
            force_conflict_on_page: None,
        });

        let local_path = temp_workspace_path("crud");
        let cfg = SyncConfig {
            api_url: Some(base_url),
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

        stop.store(true, Ordering::Relaxed);
        if let Some(parent) = local_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }

    #[test]
    fn http_sync_falls_back_to_local_cache_when_empty_or_offline_and_reconciles_folders() {
        let (base_url, server_state, stop) = spawn_mock_api(MockServerState {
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
            api_url: Some(base_url),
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

        stop.store(true, Ordering::Relaxed);
        if let Some(parent) = local_path.parent() {
            let _ = fs::remove_dir_all(parent);
        }
    }
}
