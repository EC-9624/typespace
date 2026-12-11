use std::sync::{Arc, OnceLock};

use prosemirror_rs::Schema;
use serde_json::{Value, json};

/// Shared Typespace ProseMirror schema compiled once via `prosemirror-rs`.
///
/// Mirrors `src/client/editor/schema.ts` 1:1 so documents are wire-compatible
/// between the Web (`effect/ui` + JS ProseMirror) and Native (`GPUI` + `prosemirror-rs`) apps.
pub fn typespace_schema() -> Arc<Schema> {
    static SCHEMA: OnceLock<Arc<Schema>> = OnceLock::new();
    SCHEMA
        .get_or_init(|| {
            let spec = json!({
                "nodes": {
                    "doc": {
                        "content": "block+"
                    },
                    "paragraph": {
                        "group": "block",
                        "content": "inline*"
                    },
                    "heading": {
                        "group": "block",
                        "content": "inline*",
                        "defining": true,
                        "attrs": {
                            "id": { "default": "" },
                            "level": { "default": 1 }
                        }
                    },
                    "blockquote": {
                        "group": "block",
                        "content": "inline*",
                        "defining": true
                    },
                    "callout": {
                        "group": "block",
                        "content": "inline*",
                        "defining": true
                    },
                    "checklist_item": {
                        "group": "block",
                        "content": "inline*",
                        "defining": true,
                        "attrs": {
                            "checked": { "default": false }
                        }
                    },
                    "code_block": {
                        "group": "block",
                        "content": "text*",
                        "marks": "",
                        "code": true,
                        "defining": true,
                        "attrs": {
                            "language": { "default": "TypeScript" }
                        }
                    },
                    "horizontal_rule": {
                        "group": "block"
                    },
                    "image_block": {
                        "group": "block",
                        "atom": true,
                        "attrs": {
                            "src": { "default": "" },
                            "caption": { "default": "" },
                            "widthPct": { "default": 100 }
                        }
                    },
                    "hard_break": {
                        "inline": true,
                        "group": "inline",
                        "selectable": false
                    },
                    "text": {
                        "group": "inline"
                    }
                },
                "marks": {
                    "bold": {},
                    "italic": {},
                    "underline": {},
                    "strike": {},
                    "code": { "code": true },
                    "highlight": {},
                    "link": {
                        "inclusive": false,
                        "attrs": {
                            "href": { "default": "" }
                        }
                    }
                }
            });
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
pub fn plain_text_from_doc(doc: &Value) -> String {
    let mut parts = Vec::new();
    collect_text(doc, &mut parts);
    parts.join(" ")
}

fn collect_text(node: &Value, out: &mut Vec<String>) {
    if let Some(text) = node.get("text").and_then(Value::as_str) {
        if !text.trim().is_empty() {
            out.push(text.to_owned());
        }
        return;
    }
    if let Some(children) = node.get("content").and_then(Value::as_array) {
        for child in children {
            collect_text(child, out);
        }
    }
}

/// Serialize a Typespace ProseMirror JSON document to clean Markdown.
pub fn doc_to_markdown(title: &str, doc: &Value) -> String {
    let mut lines = Vec::new();
    let trimmed_title = title.trim();
    if !trimmed_title.is_empty() {
        lines.push(format!("# {trimmed_title}"));
        lines.push(String::new());
    }

    if let Some(blocks) = doc.get("content").and_then(Value::as_array) {
        for block in blocks {
            let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
            match block_type {
                "paragraph" => {
                    lines.push(inline_markdown(block));
                    lines.push(String::new());
                }
                "heading" => {
                    let level = block
                        .pointer("/attrs/level")
                        .and_then(Value::as_u64)
                        .unwrap_or(1);
                    let prefix = if level == 2 { "##" } else { "#" };
                    lines.push(format!("{prefix} {}", inline_markdown(block)));
                    lines.push(String::new());
                }
                "blockquote" => {
                    lines.push(format!("> {}", inline_markdown(block)));
                    lines.push(String::new());
                }
                "callout" => {
                    lines.push(format!("> [!NOTE] {}", inline_markdown(block)));
                    lines.push(String::new());
                }
                "checklist_item" => {
                    let checked = block
                        .pointer("/attrs/checked")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let box_mark = if checked { "x" } else { " " };
                    lines.push(format!("- [{box_mark}] {}", inline_markdown(block)));
                }
                "code_block" => {
                    let lang = block
                        .pointer("/attrs/language")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    lines.push(format!("```{}", lang.to_lowercase()));
                    lines.push(raw_text(block));
                    lines.push("```".to_owned());
                    lines.push(String::new());
                }
                "horizontal_rule" => {
                    lines.push("---".to_owned());
                    lines.push(String::new());
                }
                "image_block" => {
                    let src = block
                        .pointer("/attrs/src")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let caption = block
                        .pointer("/attrs/caption")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    lines.push(format!("![{caption}]({src})"));
                    lines.push(String::new());
                }
                _ => {}
            }
        }
    }

    lines.join("\n").trim_end().to_owned()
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
            out.push_str("  \n");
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
                    "strike" => format!("~~{rendered}~~"),
                    "highlight" => format!("=={rendered}=="),
                    "link" => {
                        let href = mark
                            .pointer("/attrs/href")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        format!("[{rendered}]({href})")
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

    #[test]
    fn schema_compiles_and_validates_empty_doc() {
        let schema = typespace_schema();
        let state = EditorState::new(schema, &empty_doc(), None).expect("empty doc valid");
        assert_eq!(state.doc().child_count(), 1);
    }
}
