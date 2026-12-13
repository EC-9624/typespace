use std::sync::{Arc, OnceLock};

use prosemirror_rs::Schema;
use serde_json::{Value, json};

const PROSEMIRROR_SCHEMA_JSON: &str =
    include_str!("../../../contracts/prosemirror-schema.json");

/// Shared Typespace ProseMirror schema compiled once via `prosemirror-rs`.
///
/// Embedded directly from `contracts/prosemirror-schema.json` (generated from
/// `packages/shared/src/domain/prosemirror-spec.ts`) so documents are wire-compatible
/// between the Web (`apps/web`) and Native (`apps/native`) clients.
pub fn typespace_schema() -> Arc<Schema> {
    static SCHEMA: OnceLock<Arc<Schema>> = OnceLock::new();
    SCHEMA
        .get_or_init(|| {
            let spec: Value = serde_json::from_str(PROSEMIRROR_SCHEMA_JSON)
                .expect("valid contracts/prosemirror-schema.json");
            Arc::new(Schema::from_json(&spec).expect("valid Typespace ProseMirror schema"))
        })
        .clone()
}

pub fn empty_doc() -> Value {
    json!({
        "type": "doc",
        "content": [
            { "type": "paragraph" }
        ]
    })
}

/// Extract searchable plain text from a ProseMirror JSON document.
/// Mirrors `extractPlainText` in `packages/shared/src/domain/document.ts`.
pub fn plain_text_from_doc(doc: &Value) -> String {
    let Some(blocks) = doc.get("content").and_then(Value::as_array) else {
        return String::new();
    };
    let mut parts = Vec::new();
    for block in blocks {
        let text = block_plain_text_value(block);
        if !text.is_empty() {
            parts.push(text);
        }
    }
    parts.join("\n")
}

fn block_plain_text_value(node: &Value) -> String {
    let block_type = node.get("type").and_then(Value::as_str).unwrap_or("");
    match block_type {
        "image_block" => node
            .pointer("/attrs/caption")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned(),
        "horizontal_rule" => String::new(),
        _ => raw_text(node).trim().to_owned(),
    }
}

/// Serialize a Typespace ProseMirror JSON document to clean Markdown.
/// Mirrors `exportPageToMarkdown` in `packages/shared/src/domain/export.ts`.
pub fn doc_to_markdown(title: &str, doc: &Value) -> String {
    let trimmed_title = title.trim();
    let heading = if trimmed_title.is_empty() {
        "# Untitled".to_owned()
    } else {
        format!("# {trimmed_title}")
    };

    let mut lines = vec![heading, String::new()];
    if let Some(blocks) = doc.get("content").and_then(Value::as_array) {
        for block in blocks {
            lines.push(render_markdown_block(block));
        }
    }

    collapse_excess_newlines(&lines.join("\n\n"))
        .trim()
        .to_owned()
}

fn render_markdown_block(block: &Value) -> String {
    let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
    let inline = inline_markdown(block);

    match block_type {
        "paragraph" => inline.replace('\n', "  \n"),
        "heading" => {
            let level = block
                .pointer("/attrs/level")
                .and_then(Value::as_u64)
                .unwrap_or(1);
            if level == 2 {
                format!("## {inline}")
            } else {
                format!("# {inline}")
            }
        }
        "blockquote" => inline
            .split('\n')
            .map(|line| {
                if line.is_empty() {
                    ">".to_owned()
                } else {
                    format!("> {line}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        "callout" => {
            let mut split = inline.split('\n');
            let first = split.next().unwrap_or("");
            let head = if first.is_empty() {
                "> **Note:**".to_owned()
            } else {
                format!("> **Note:** {first}")
            };
            let mut out = vec![head];
            for line in split {
                if line.is_empty() {
                    out.push(">".to_owned());
                } else {
                    out.push(format!("> {line}"));
                }
            }
            out.join("\n")
        }
        "checklist_item" => {
            let checked = block
                .pointer("/attrs/checked")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let prefix = if checked { "- [x]" } else { "- [ ]" };
            format!("{prefix} {inline}")
        }
        "code_block" => {
            let language = block
                .pointer("/attrs/language")
                .and_then(Value::as_str)
                .unwrap_or("");
            format!("```{language}\n{}\n```", raw_text(block))
        }
        "horizontal_rule" => "---".to_owned(),
        "image_block" => {
            let src = sanitize_url(block.pointer("/attrs/src").and_then(Value::as_str));
            let caption = block
                .pointer("/attrs/caption")
                .and_then(Value::as_str)
                .unwrap_or("Image");
            format!("![{caption}]({src})")
        }
        _ => String::new(),
    }
}

fn sanitize_url(raw: Option<&str>) -> &str {
    let Some(raw) = raw else {
        return "";
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "";
    }
    let normalized: String = trimmed
        .chars()
        .filter(|ch| (*ch as u32) > 32)
        .collect::<String>()
        .to_lowercase();

    if normalized.starts_with("javascript:")
        || normalized.starts_with("vbscript:")
        || normalized.starts_with("data:text/html")
    {
        return "";
    }

    if normalized.starts_with("http://")
        || normalized.starts_with("https://")
        || normalized.starts_with("mailto:")
        || normalized.starts_with("data:image/")
        || normalized.starts_with("blob:")
        || normalized.starts_with('/')
        || normalized.starts_with("./")
        || normalized.starts_with("../")
        || normalized.starts_with('#')
    {
        return trimmed;
    }

    ""
}

fn collapse_excess_newlines(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut consecutive_newlines = 0usize;
    for ch in input.chars() {
        if ch == '\n' {
            consecutive_newlines += 1;
            if consecutive_newlines <= 2 {
                out.push('\n');
            }
        } else {
            consecutive_newlines = 0;
            out.push(ch);
        }
    }
    out
}

fn raw_text(node: &Value) -> String {
    let mut out = String::new();
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for child in children {
            if let Some(text) = child.get("text").and_then(Value::as_str) {
                out.push_str(text);
            } else if child.get("type").and_then(Value::as_str) == Some("hard_break") {
                out.push('\n');
            }
        }
    }
    out
}

fn inline_markdown(node: &Value) -> String {
    let mut out = String::new();
    let Some(children) = node.get("content").and_then(Value::as_array) else {
        return out;
    };
    for child in children {
        if child.get("type").and_then(Value::as_str) == Some("hard_break") {
            out.push('\n');
            continue;
        }
        let Some(text) = child.get("text").and_then(Value::as_str) else {
            continue;
        };
        let mut rendered = text.to_owned();
        if let Some(marks) = child.get("marks").and_then(Value::as_array) {
            for mark in marks {
                let kind = mark.get("type").and_then(Value::as_str).unwrap_or("");
                rendered = match kind {
                    "code" => format!("`{rendered}`"),
                    "bold" => format!("**{rendered}**"),
                    "italic" => format!("*{rendered}*"),
                    "underline" => format!("<u>{rendered}</u>"),
                    "strike" => format!("~~{rendered}~~"),
                    "highlight" => format!("=={rendered}=="),
                    "link" => {
                        let safe_href =
                            sanitize_url(mark.pointer("/attrs/href").and_then(Value::as_str));
                        if safe_href.is_empty() {
                            rendered
                        } else {
                            format!("[{rendered}]({safe_href})")
                        }
                    }
                    _ => rendered,
                };
            }
        }
        out.push_str(&rendered);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use prosemirror_rs::EditorState;
    use serde::Deserialize;

    const PARITY_FIXTURES_JSON: &str =
        include_str!("../../../contracts/parity-fixtures.json");

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ParityFixtures {
        version: u32,
        markdown_export: Vec<MarkdownExportFixture>,
        plain_text: Vec<PlainTextFixture>,
        seed_workspace: SeedWorkspaceFixture,
        filesystem_tree: FilesystemTreeFixture,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct MarkdownExportFixture {
        name: String,
        title: String,
        doc: Value,
        expected_markdown: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PlainTextFixture {
        name: String,
        doc: Value,
        expected_tokens: Vec<String>,
        expect_empty: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SeedWorkspaceFixture {
        default_workspace_id: String,
        folders: Vec<SeedFolderFixture>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SeedFolderFixture {
        id: String,
        name: String,
        is_open: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FilesystemTreeFixture {
        folders: Vec<FilesystemFolderFixture>,
        pages: Vec<FilesystemPageFixture>,
        ancestor_chain_cases: Vec<AncestorChainCase>,
        can_move_folder_cases: Vec<CanMoveFolderCase>,
        delete_reparent_case: DeleteReparentCase,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FilesystemFolderFixture {
        id: String,
        parent_id: Option<String>,
        name: String,
        is_open: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FilesystemPageFixture {
        id: String,
        folder_id: Option<String>,
        kind: crate::workspace::FileKind,
        title: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct AncestorChainCase {
        folder_id: String,
        expected_ids: Vec<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct CanMoveFolderCase {
        folder_id: String,
        target_parent_id: Option<String>,
        expected: bool,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct DeleteReparentCase {
        deleted_folder_id: String,
        expected_folders: Vec<ExpectedFolderParent>,
        expected_pages: Vec<ExpectedPageFolder>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExpectedFolderParent {
        id: String,
        parent_id: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct ExpectedPageFolder {
        id: String,
        folder_id: Option<String>,
    }

    fn load_parity_fixtures() -> ParityFixtures {
        let fixtures: ParityFixtures =
            serde_json::from_str(PARITY_FIXTURES_JSON).expect("valid parity-fixtures.json");
        assert_eq!(fixtures.version, 1);
        fixtures
    }

    #[test]
    fn schema_compiles_and_validates_empty_doc() {
        let schema = typespace_schema();
        let state = EditorState::new(schema, &empty_doc(), None).expect("empty doc valid");
        assert_eq!(state.doc().child_count(), 1);
    }

    #[test]
    fn parity_fixtures_markdown_export_matches_canonical_ts() {
        let schema = typespace_schema();
        let fixtures = load_parity_fixtures();
        assert!(!fixtures.markdown_export.is_empty());

        for fixture in &fixtures.markdown_export {
            EditorState::new(schema.clone(), &fixture.doc, None).unwrap_or_else(|err| {
                panic!(
                    "markdownExport fixture '{}' failed schema validation: {err}",
                    fixture.name
                )
            });

            let actual = doc_to_markdown(&fixture.title, &fixture.doc);
            assert_eq!(
                actual, fixture.expected_markdown,
                "markdownExport parity drift in fixture '{}'",
                fixture.name
            );
        }
    }

    #[test]
    fn parity_fixtures_plain_text_matches_canonical_ts() {
        let fixtures = load_parity_fixtures();
        assert!(!fixtures.plain_text.is_empty());

        for fixture in &fixtures.plain_text {
            let actual = plain_text_from_doc(&fixture.doc);
            assert_eq!(
                actual.trim().is_empty(),
                fixture.expect_empty,
                "plainText emptiness mismatch in fixture '{}' (actual: {actual:?})",
                fixture.name
            );
            for token in &fixture.expected_tokens {
                assert!(
                    actual.contains(token),
                    "plainText fixture '{}' missing expected token {token:?} in {actual:?}",
                    fixture.name
                );
            }
        }
    }

    #[test]
    fn parity_fixtures_seed_workspace_matches_canonical_ts() {
        let fixtures = load_parity_fixtures();
        let seed = crate::workspace::WorkspaceData::seed();

        assert_eq!(
            crate::config::DEFAULT_WORKSPACE_ID,
            fixtures.seed_workspace.default_workspace_id
        );
        assert_eq!(
            seed.workspace_id,
            fixtures.seed_workspace.default_workspace_id
        );
        assert_eq!(seed.folders.len(), fixtures.seed_workspace.folders.len());

        for (actual, expected) in seed.folders.iter().zip(&fixtures.seed_workspace.folders) {
            assert_eq!(actual.id, expected.id);
            assert_eq!(actual.name, expected.name);
            assert_eq!(actual.is_open, expected.is_open);
        }
    }

    #[test]
    fn parity_fixtures_filesystem_tree_matches_canonical_ts() {
        use crate::workspace::{
            DirectoryLayout, Folder, Page, SORT_ORDER_STEP, WorkspaceData, WorkspaceView,
        };
        use typespace_ui::ThemeMode;

        let fixtures = load_parity_fixtures();
        let tree = &fixtures.filesystem_tree;

        let mut ws = WorkspaceData {
            workspace_id: crate::config::default_workspace_id(),
            folders: tree
                .folders
                .iter()
                .enumerate()
                .map(|(idx, f)| Folder {
                    id: f.id.clone(),
                    parent_id: f.parent_id.clone(),
                    name: f.name.clone(),
                    is_open: f.is_open,
                    sort_order: (idx as i64) * SORT_ORDER_STEP,
                })
                .collect(),
            pages: tree
                .pages
                .iter()
                .enumerate()
                .map(|(idx, p)| Page {
                    id: p.id.clone(),
                    folder_id: p.folder_id.clone(),
                    kind: p.kind,
                    title: p.title.clone(),
                    doc: empty_doc(),
                    sort_order: (idx as i64) * SORT_ORDER_STEP,
                    draft_version: 1,
                    updated_at: 0,
                })
                .collect(),
            active_page_id: tree.pages[0].id.clone(),
            active_view: WorkspaceView::File {
                page_id: tree.pages[0].id.clone(),
            },
            directory_layout: DirectoryLayout::List,
            theme: ThemeMode::Light,
            sidebar_open: true,
        };

        assert!(!tree.ancestor_chain_cases.is_empty());
        for case in &tree.ancestor_chain_cases {
            let actual_ids: Vec<String> = ws
                .folder_ancestors(&case.folder_id)
                .into_iter()
                .map(|f| f.id.clone())
                .collect();
            assert_eq!(
                actual_ids, case.expected_ids,
                "ancestorChain mismatch for '{}'",
                case.folder_id
            );
        }

        assert!(!tree.can_move_folder_cases.is_empty());
        for case in &tree.can_move_folder_cases {
            let actual = ws.can_move_folder_into(&case.folder_id, case.target_parent_id.as_deref());
            assert_eq!(
                actual, case.expected,
                "canMoveFolderInto mismatch for '{}' -> {:?}",
                case.folder_id, case.target_parent_id
            );
        }

        assert!(ws.delete_folder(&tree.delete_reparent_case.deleted_folder_id));
        let actual_folders: Vec<(String, Option<String>)> = ws
            .folders
            .iter()
            .map(|f| (f.id.clone(), f.parent_id.clone()))
            .collect();
        let expected_folders: Vec<(String, Option<String>)> = tree
            .delete_reparent_case
            .expected_folders
            .iter()
            .map(|f| (f.id.clone(), f.parent_id.clone()))
            .collect();
        assert_eq!(actual_folders, expected_folders);

        let actual_pages: Vec<(String, Option<String>)> = ws
            .pages
            .iter()
            .map(|p| (p.id.clone(), p.folder_id.clone()))
            .collect();
        let expected_pages: Vec<(String, Option<String>)> = tree
            .delete_reparent_case
            .expected_pages
            .iter()
            .map(|p| (p.id.clone(), p.folder_id.clone()))
            .collect();
        assert_eq!(actual_pages, expected_pages);
    }
}
