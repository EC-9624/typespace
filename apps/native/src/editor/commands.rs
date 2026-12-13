use std::ops::Range;
use std::sync::OnceLock;

use prosemirror_rs::model::{Fragment, MarkSet, Node, Schema, Slice};
use prosemirror_rs::transform::{AttrStep, MarkOrType, Step, Transform};
use prosemirror_rs::{EditorState, History, Selection, commands};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::editor::blocks::{MarkKind, block_plain_text, block_text_before};
use typespace_ui::{Icon, byte_to_utf16, step_offset, utf16_to_byte};

const BLOCK_REGISTRY_JSON: &str = include_str!("../../../../contracts/block-registry.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeBlockRegistry {
    blocks: Vec<BlockDescriptor>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockDescriptor {
    pub id: String,
    pub node_type: String,
    pub label: String,
    pub short_label: String,
    pub description: String,
    pub icon: String,
    pub keywords: Vec<String>,
    pub shortcut_hint: String,
    pub turn_into: bool,
}

fn block_registry_entries() -> &'static [BlockDescriptor] {
    static REGISTRY: OnceLock<RuntimeBlockRegistry> = OnceLock::new();
    &REGISTRY
        .get_or_init(|| {
            serde_json::from_str(BLOCK_REGISTRY_JSON)
                .expect("valid contracts/block-registry.json")
        })
        .blocks
}

/// Slash command target kinds available in the `/` block picker and `Turn into` menu.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlashBlockOption {
    Paragraph,
    Heading1,
    Heading2,
    Checklist,
    Callout,
    Quote,
    CodeBlock,
    Divider,
    Image,
}

impl SlashBlockOption {
    pub const ALL: &'static [Self] = &[
        Self::Paragraph,
        Self::Heading1,
        Self::Heading2,
        Self::Checklist,
        Self::Callout,
        Self::Quote,
        Self::CodeBlock,
        Self::Divider,
        Self::Image,
    ];

    pub const TURN_INTO: &'static [Self] = &[
        Self::Paragraph,
        Self::Heading1,
        Self::Heading2,
        Self::Checklist,
        Self::Callout,
        Self::Quote,
        Self::CodeBlock,
    ];

    pub const fn id(self) -> &'static str {
        match self {
            Self::Paragraph => "paragraph",
            Self::Heading1 => "heading1",
            Self::Heading2 => "heading2",
            Self::Checklist => "checklist_item",
            Self::Callout => "callout",
            Self::Quote => "blockquote",
            Self::CodeBlock => "code_block",
            Self::Divider => "horizontal_rule",
            Self::Image => "image_block",
        }
    }

    pub fn descriptor(self) -> &'static BlockDescriptor {
        let id = self.id();
        block_registry_entries()
            .iter()
            .find(|entry| entry.id == id)
            .unwrap_or_else(|| panic!("missing block descriptor '{id}' in block-registry.json"))
    }

    pub fn node_type(self) -> &'static str {
        &self.descriptor().node_type
    }

    pub fn label(self) -> &'static str {
        &self.descriptor().label
    }

    pub fn short_label(self) -> &'static str {
        &self.descriptor().short_label
    }

    pub fn shortcut(self) -> &'static str {
        &self.descriptor().shortcut_hint
    }

    pub fn supports_turn_into(self) -> bool {
        self.descriptor().turn_into
    }

    pub fn icon(self) -> Icon {
        match self.descriptor().icon.as_str() {
            "paragraph" => Icon::Paragraph,
            "heading1" => Icon::Heading1,
            "heading2" => Icon::Heading2,
            "checklist" => Icon::Checklist,
            "callout" => Icon::Callout,
            "blockquote" => Icon::Blockquote,
            "code" => Icon::Code,
            "divider" => Icon::Divider,
            "image" => Icon::Image,
            other => panic!("unknown block icon '{other}' in contracts/block-registry.json"),
        }
    }

    pub fn matches(self, query: &str) -> bool {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return true;
        }
        let desc = self.descriptor();
        desc.label.to_lowercase().contains(&q)
            || desc.short_label.to_lowercase().contains(&q)
            || desc.description.to_lowercase().contains(&q)
            || desc.id.to_lowercase().contains(&q)
            || desc
                .keywords
                .iter()
                .any(|kw| kw.to_lowercase().contains(&q))
    }

    fn textblock_spec(self, state: &EditorState) -> Option<(&'static str, Option<Value>)> {
        let node_type = self.node_type();
        match self {
            Self::Paragraph | Self::Callout | Self::Quote => Some((node_type, None)),
            Self::Heading1 => Some((
                node_type,
                Some(json!({ "id": next_heading_id(state), "level": 1 })),
            )),
            Self::Heading2 => Some((
                node_type,
                Some(json!({ "id": next_heading_id(state), "level": 2 })),
            )),
            Self::Checklist => Some((node_type, Some(json!({ "checked": false })))),
            Self::CodeBlock => Some((node_type, Some(json!({ "language": "Rust" })))),
            Self::Divider | Self::Image => None,
        }
    }
}

pub fn apply_insert_text(state: &mut EditorState, history: &mut History, text: &str) -> bool {
    if text.ends_with([' ', '`', '-']) && try_markdown_input_rule(state, history, text) {
        return true;
    }
    let Ok(Some(tr)) = commands::insert_text(state, text) else {
        return false;
    };
    commit(state, history, tr)
}

/// Apply Typespace Markdown block input rules (`# `, `## `, `> `, `[] `, `---`, `` ``` ``).
fn try_markdown_input_rule(state: &mut EditorState, history: &mut History, incoming: &str) -> bool {
    let Selection::Text { anchor, head } = state.selection() else {
        return false;
    };
    if anchor != head {
        return false;
    }
    let Ok(resolved) = state.doc().resolve(head) else {
        return false;
    };
    if resolved.depth() != 1 || resolved.parent().type_name() != "paragraph" {
        return false;
    }
    let block_pos = resolved.before(1).unwrap_or(0);
    let start = resolved.start(1);
    let prefix = block_text_before(resolved.parent(), head.saturating_sub(start));
    let candidate = format!("{prefix}{incoming}");

    let option = match candidate.as_str() {
        "# " => Some(SlashBlockOption::Heading1),
        "## " => Some(SlashBlockOption::Heading2),
        "> " => Some(SlashBlockOption::Quote),
        "[] " | "[ ] " => Some(SlashBlockOption::Checklist),
        "```" => Some(SlashBlockOption::CodeBlock),
        "---" if resolved.parent().content_size() == head.saturating_sub(start) => {
            let Some(node) = state.doc().node_at(block_pos) else {
                return false;
            };
            let Some(slice) = divider_slice(state.schema()) else {
                return false;
            };
            let mut edit = Transform::new(state.doc().clone());
            edit.replace(block_pos, Some(block_pos + node.node_size()), Some(slice));
            return commit_transform(state, history, edit, Some(block_pos + 2), true);
        }
        _ => None,
    };
    let Some((node_name, attrs)) = option.and_then(|opt| opt.textblock_spec(state)) else {
        return false;
    };
    transform_block_prefix(state, history, block_pos, start..head, node_name, attrs)
}

fn transform_block_prefix(
    state: &mut EditorState,
    history: &mut History,
    block_pos: usize,
    delete_range: Range<usize>,
    node_name: &str,
    attrs: Option<Value>,
) -> bool {
    let Some(node_type) = state.schema().node_type(node_name) else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    if delete_range.start < delete_range.end {
        edit.delete(delete_range.start, delete_range.end);
    }
    edit.set_node_markup(block_pos, Some(node_type), attrs, None);
    commit_transform(state, history, edit, Some(block_pos + 1), true)
}

pub fn apply_slash_option(
    state: &mut EditorState,
    history: &mut History,
    slash_range: Range<usize>,
    option: SlashBlockOption,
) -> bool {
    let Ok(resolved) = state.doc().resolve(slash_range.start) else {
        return false;
    };
    if resolved.depth() == 0 {
        return false;
    }
    let block_pos = resolved.before(1).unwrap_or(0);

    if option == SlashBlockOption::Divider {
        let Some(slice) = divider_slice(state.schema()) else {
            return false;
        };
        let mut edit = Transform::new(state.doc().clone());
        edit.delete(slash_range.start, slash_range.end);
        let Some(replace_from) = replace_empty_or_insert_after(&mut edit, block_pos, slice, false)
        else {
            return false;
        };
        return commit_transform(state, history, edit, Some(replace_from + 2), true);
    }

    let Some((node_name, attrs)) = option.textblock_spec(state) else {
        return false;
    };

    transform_block_prefix(state, history, block_pos, slash_range, node_name, attrs)
}

pub fn apply_enter(
    state: &mut EditorState,
    history: &mut History,
    shift: bool,
    primary: bool,
) -> bool {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return false;
    };
    let Ok(resolved) = state.doc().resolve(bounds.start) else {
        return false;
    };
    if resolved.depth() == 0 {
        return false;
    }
    let parent = resolved.parent();
    let block_pos = resolved.before(1).unwrap_or(0);

    // ⌘+Enter exits container blocks into a fresh paragraph below.
    if primary {
        let Some(para) = empty_node(state.schema(), "paragraph") else {
            return false;
        };
        let insert_at = block_pos + parent.node_size();
        let mut edit = Transform::new(state.doc().clone());
        edit.replace(insert_at, Some(insert_at), Some(single_node_slice(para)));
        return commit_transform(state, history, edit, Some(insert_at + 1), true);
    }

    // Code block Enter: Shift+Enter always adds a newline; Enter on empty resets to paragraph;
    // 2nd Enter at the end (trailing `\n`) strips the blank line and exits into a paragraph below!
    if parent.type_name() == "code_block" {
        if shift {
            return apply_insert_text(state, history, "\n");
        }
        if bounds.start == bounds.end {
            if parent.content_size() == 0 {
                return transform_block_prefix(
                    state,
                    history,
                    block_pos,
                    bounds.start..bounds.start,
                    "paragraph",
                    None,
                );
            }
            if bounds.start == resolved.end(1) && block_plain_text(parent).ends_with('\n') {
                return exit_trailing_break_to_paragraph(
                    state,
                    history,
                    block_pos,
                    parent.node_size(),
                    bounds.start,
                );
            }
        }
        return apply_insert_text(state, history, "\n");
    }

    if shift {
        return insert_hard_break(state, history, bounds.start, bounds.end);
    }

    // Empty special block resets back to a plain paragraph.
    if parent.content_size() == 0 && parent.type_name() != "paragraph" {
        return transform_block_prefix(
            state,
            history,
            block_pos,
            bounds.start..bounds.start,
            "paragraph",
            None,
        );
    }

    // Callout & Blockquote Enter (matches web `handleContainerEnter`):
    // 1st Enter adds a line break inside the container; 2nd Enter at the end strips
    // the trailing break and exits cleanly into a fresh paragraph below.
    if matches!(parent.type_name(), "callout" | "blockquote") {
        let at_trailing_break = bounds.start == bounds.end
            && bounds.start == resolved.end(1)
            && parent
                .last_child()
                .is_some_and(|c| c.type_name() == "hard_break");
        if at_trailing_break {
            return exit_trailing_break_to_paragraph(
                state,
                history,
                block_pos,
                parent.node_size(),
                bounds.start,
            );
        }
        return insert_hard_break(state, history, bounds.start, bounds.end);
    }

    // Non-empty checklist item splits into a new unchecked checklist item.
    if parent.type_name() == "checklist_item" {
        let Some(check_type) = state.schema().node_type("checklist_item") else {
            return false;
        };
        let mut edit = Transform::new(state.doc().clone());
        if bounds.start != bounds.end {
            edit.delete(bounds.start, bounds.end);
        }
        let split_pos = bounds.start;
        if edit
            .split(split_pos, Some(1), Some(&[Some(check_type)]))
            .is_err()
        {
            return false;
        }
        let new_block_pos = split_pos + 1;
        if edit
            .doc()
            .node_at(new_block_pos)
            .is_some_and(|n| n.type_name() == "checklist_item")
        {
            let _ = edit.step(Step::Attr(AttrStep {
                pos: new_block_pos,
                attr: "checked".into(),
                value: json!(false),
            }));
        }
        return commit_transform(state, history, edit, Some(split_pos + 2), true);
    }

    let Ok(Some(mut tr)) = commands::split_block(state) else {
        return false;
    };
    tr.close_history();
    commit(state, history, tr)
}

pub fn apply_backspace(state: &mut EditorState, history: &mut History, word: bool) -> bool {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return false;
    };
    if bounds.start != bounds.end {
        return apply_insert_text(state, history, "");
    }

    let head = bounds.start;
    let Ok(resolved) = state.doc().resolve(head) else {
        return false;
    };
    if resolved.depth() == 0 {
        return false;
    }
    let start = resolved.start(resolved.depth());
    let block_pos = resolved.before(1).unwrap_or(0);

    // At the start of a non-paragraph block, reset to paragraph first.
    if head == start && resolved.parent().type_name() != "paragraph" {
        return transform_block_prefix(state, history, block_pos, head..head, "paragraph", None);
    }

    if head > start {
        let before = block_text_before(resolved.parent(), head - start);
        let target_byte = step_offset(&before, before.len(), true, word);
        let target_doc = start + byte_to_utf16(&before, target_byte);
        if let Ok(Some(tr)) = commands::delete_to(state, target_doc) {
            return commit(state, history, tr);
        }
    }

    // Delete an immediately preceding non-text block (e.g. divider) cleanly.
    if head == start && block_pos > 0 {
        let idx = resolved.index(0);
        if idx > 0
            && let Some(prev) = state.doc().child(idx - 1)
            && !prev.is_textblock()
        {
            let prev_start = block_pos.saturating_sub(prev.node_size());
            let mut edit = Transform::new(state.doc().clone());
            edit.delete(prev_start, block_pos);
            return commit_transform(state, history, edit, Some(prev_start + 1), true);
        }
    }

    if let Ok(Some(mut tr)) = commands::join_backward(state) {
        tr.close_history();
        return commit(state, history, tr);
    }
    false
}

pub fn apply_delete_forward(state: &mut EditorState, history: &mut History) -> bool {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return false;
    };
    if bounds.start != bounds.end {
        return apply_insert_text(state, history, "");
    }

    let head = bounds.start;
    let Ok(resolved) = state.doc().resolve(head) else {
        return false;
    };
    if resolved.depth() == 0 {
        return false;
    }
    let start = resolved.start(resolved.depth());
    let end = resolved.end(resolved.depth());

    if head < end {
        let full = block_plain_text(resolved.parent());
        let cur_byte = utf16_to_byte(&full, head - start);
        let next_byte = step_offset(&full, cur_byte, false, false);
        if let Ok(Some(tr)) = commands::delete_to(state, start + byte_to_utf16(&full, next_byte)) {
            return commit(state, history, tr);
        }
    }

    if let Ok(Some(mut tr)) = commands::join_forward(state) {
        tr.close_history();
        return commit(state, history, tr);
    }
    false
}

pub fn apply_tab_in_code_block(
    state: &mut EditorState,
    history: &mut History,
    shift: bool,
) -> bool {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return false;
    };
    let Ok(resolved) = state.doc().resolve(bounds.start) else {
        return false;
    };
    if resolved.depth() == 0 || resolved.parent().type_name() != "code_block" {
        return false;
    }
    if !shift {
        return apply_insert_text(state, history, "  ");
    }
    let start = resolved.start(resolved.depth());
    let before = block_text_before(resolved.parent(), bounds.start.saturating_sub(start));
    let line_start_byte = before.rfind('\n').map_or(0, |i| i + 1);
    let spaces = before[line_start_byte..]
        .chars()
        .take(2)
        .take_while(|c| *c == ' ')
        .count();
    if spaces == 0 {
        return true;
    }
    let del_start = start + byte_to_utf16(&before, line_start_byte);
    let mut edit = Transform::new(state.doc().clone());
    edit.delete(del_start, del_start + spaces);
    commit_transform(
        state,
        history,
        edit,
        Some(bounds.start.saturating_sub(spaces)),
        false,
    )
}

pub fn apply_toggle_mark(state: &mut EditorState, history: &mut History, mark: MarkKind) -> bool {
    let Ok(Some(mut tr)) = commands::toggle_mark_json(state, &json!({ "type": mark.as_str() })) else {
        return false;
    };
    tr.close_history();
    commit(state, history, tr)
}

pub fn apply_set_link(state: &mut EditorState, history: &mut History, href: &str) -> bool {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return false;
    };
    if bounds.start == bounds.end {
        return false;
    }
    let trimmed = href.trim();
    let normalized = if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("mailto:")
    {
        trimmed.to_owned()
    } else {
        format!("https://{trimmed}")
    };

    let Some(link_type) = state.schema().mark_type("link") else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    edit.remove_mark(bounds.start, bounds.end, Some(MarkOrType::MarkType(link_type)));
    if !normalized.is_empty()
        && let Ok(mark) = state
            .schema()
            .parse_mark(&json!({ "type": "link", "attrs": { "href": normalized } }))
    {
        edit.add_mark(bounds.start, bounds.end, mark);
    }
    commit_transform(state, history, edit, None, true)
}

pub fn apply_remove_link_in_range(
    state: &mut EditorState,
    history: &mut History,
    range: Range<usize>,
) -> bool {
    let Some(link_type) = state.schema().mark_type("link") else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    edit.remove_mark(range.start, range.end, Some(MarkOrType::MarkType(link_type)));
    commit_transform(state, history, edit, None, true)
}

pub fn apply_toggle_checklist(
    state: &mut EditorState,
    history: &mut History,
    node_pos: usize,
) -> bool {
    let Some(node) = state.doc().node_at(node_pos) else {
        return false;
    };
    let current = node
        .attrs()
        .get("checked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    apply_set_node_attr(
        state,
        history,
        node_pos,
        "checklist_item",
        "checked",
        json!(!current),
    )
}

pub fn apply_move_block(
    state: &mut EditorState,
    history: &mut History,
    block_index: usize,
    up: bool,
) -> bool {
    let count = state.doc().child_count();
    let target_index = if up {
        let Some(prev) = block_index.checked_sub(1) else {
            return false;
        };
        prev
    } else if block_index + 1 < count {
        block_index + 1
    } else {
        return false;
    };
    apply_move_block_to(state, history, block_index, target_index)
}

pub fn apply_move_block_to(
    state: &mut EditorState,
    history: &mut History,
    from_index: usize,
    to_index: usize,
) -> bool {
    let count = state.doc().child_count();
    if from_index >= count || to_index >= count || from_index == to_index {
        return false;
    }

    let mut children: Vec<Node> = (0..count)
        .filter_map(|i| state.doc().child(i).cloned())
        .collect();
    let item = children.remove(from_index);
    children.insert(to_index, item);

    let mut edit = Transform::new(state.doc().clone());
    edit.replace(
        0,
        Some(state.doc().content_size()),
        Some(Slice::new(Fragment::from_array(children), 0, 0)),
    );

    let moved_pos: usize = (0..to_index)
        .filter_map(|i| edit.doc().child(i).map(Node::node_size))
        .sum();
    commit_transform(state, history, edit, Some(moved_pos + 1), true)
}

/// Append a fresh paragraph at the end of the document if the last block is not already a paragraph.
pub fn apply_append_paragraph_at_end(state: &mut EditorState, history: &mut History) -> bool {
    let count = state.doc().child_count();
    if count == 0 {
        return false;
    }
    if state
        .doc()
        .child(count - 1)
        .is_some_and(|n| n.type_name() == "paragraph")
    {
        return false;
    }
    let Some(para) = empty_node(state.schema(), "paragraph") else {
        return false;
    };
    let end_pos = state.doc().content_size();
    let mut edit = Transform::new(state.doc().clone());
    edit.replace(end_pos, Some(end_pos), Some(single_node_slice(para)));
    commit_transform(state, history, edit, Some(end_pos + 1), true)
}

/// Insert an empty paragraph below `block_index` (or focus it if it's already an empty paragraph)
/// and type `/` so the Slash Picker opens immediately.
pub fn apply_insert_slash_below(
    state: &mut EditorState,
    history: &mut History,
    block_index: usize,
) -> bool {
    let Some((block_pos, node)) = block_pos_and_node(state.doc(), block_index) else {
        return false;
    };
    if node.type_name() == "paragraph" && node.content_size() == 0 {
        let mut tr = state.transaction();
        let _ = tr.set_selection(Selection::cursor(block_pos + 1));
        if !commit(state, history, tr) {
            return false;
        }
        return apply_insert_text(state, history, "/");
    }
    let Some(para) = empty_node(state.schema(), "paragraph") else {
        return false;
    };
    let insert_at = block_pos + node.node_size();
    let mut edit = Transform::new(state.doc().clone());
    edit.replace(insert_at, Some(insert_at), Some(single_node_slice(para)));
    if !commit_transform(state, history, edit, Some(insert_at + 1), true) {
        return false;
    }
    apply_insert_text(state, history, "/")
}

/// Convert the top-level block at `block_index` to `option` (from the `⋮⋮` Block Options menu).
pub fn apply_convert_block_at(
    state: &mut EditorState,
    history: &mut History,
    block_index: usize,
    option: SlashBlockOption,
) -> bool {
    if !option.supports_turn_into() {
        return false;
    }
    let Some((block_pos, node)) = block_pos_and_node(state.doc(), block_index) else {
        return false;
    };
    if !node.is_textblock() {
        return false;
    }
    let Some((node_name, attrs)) = option.textblock_spec(state) else {
        return false;
    };
    transform_block_prefix(state, history, block_pos, block_pos..block_pos, node_name, attrs)
}

pub fn apply_duplicate_block_at(
    state: &mut EditorState,
    history: &mut History,
    block_index: usize,
) -> bool {
    let Some((block_pos, node)) = block_pos_and_node(state.doc(), block_index) else {
        return false;
    };
    let cloned = node.clone();
    let insert_at = block_pos + node.node_size();
    let mut edit = Transform::new(state.doc().clone());
    edit.replace(insert_at, Some(insert_at), Some(single_node_slice(cloned)));
    commit_transform(state, history, edit, Some(insert_at + 1), true)
}

pub fn apply_delete_block_at(
    state: &mut EditorState,
    history: &mut History,
    block_index: usize,
) -> bool {
    let Some((block_pos, node)) = block_pos_and_node(state.doc(), block_index) else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    if state.doc().child_count() <= 1 {
        let Some(para) = empty_node(state.schema(), "paragraph") else {
            return false;
        };
        edit.replace(0, Some(state.doc().content_size()), Some(single_node_slice(para)));
        return commit_transform(state, history, edit, Some(1), true);
    }
    edit.delete(block_pos, block_pos + node.node_size());
    let target = block_pos.min(edit.doc().content_size().saturating_sub(1));
    commit_transform(state, history, edit, Some(target), true)
}

/// Insert an `image_block` (plus a trailing empty paragraph if needed) at the current selection
/// or replacing `replace_range` (e.g. a `/image` slash query).
pub fn apply_insert_image(
    state: &mut EditorState,
    history: &mut History,
    src: &str,
    caption: &str,
    replace_range: Option<Range<usize>>,
) -> bool {
    let Some(img_type) = state.schema().node_type("image_block") else {
        return false;
    };
    let Some(para) = empty_node(state.schema(), "paragraph") else {
        return false;
    };
    let img_node = Node::element(
        img_type,
        json!({ "src": src, "caption": caption, "widthPct": 100 }),
        Fragment::default(),
        MarkSet::default(),
    );
    let slice = Slice::new(Fragment::from_array(vec![img_node, para]), 0, 0);

    let mut edit = Transform::new(state.doc().clone());
    if let Some(range) = replace_range {
        edit.delete(range.start, range.end);
    }
    let head = state
        .selection()
        .bounds(state.doc())
        .map(|r| r.start)
        .unwrap_or(1)
        .min(edit.doc().content_size());
    let Ok(resolved) = edit.doc().resolve(head) else {
        return false;
    };
    if resolved.depth() == 0 {
        let end = edit.doc().content_size();
        edit.replace(end, Some(end), Some(slice));
        return commit_transform(state, history, edit, Some(end + 2), true);
    }
    let block_pos = resolved.before(1).unwrap_or(0);
    let Some(from) = replace_empty_or_insert_after(&mut edit, block_pos, slice, true) else {
        return false;
    };
    commit_transform(state, history, edit, Some(from + 2), true)
}

pub fn apply_set_image_width(
    state: &mut EditorState,
    history: &mut History,
    node_pos: usize,
    width_pct: u8,
) -> bool {
    apply_set_node_attr(
        state,
        history,
        node_pos,
        "image_block",
        "widthPct",
        json!(width_pct.clamp(42, 100)),
    )
}

pub fn apply_set_image_src(
    state: &mut EditorState,
    history: &mut History,
    node_pos: usize,
    src: &str,
) -> bool {
    apply_set_node_attr(state, history, node_pos, "image_block", "src", json!(src))
}

pub fn apply_set_image_caption(
    state: &mut EditorState,
    history: &mut History,
    node_pos: usize,
    caption: &str,
) -> bool {
    apply_set_node_attr(
        state,
        history,
        node_pos,
        "image_block",
        "caption",
        json!(caption),
    )
}

fn apply_set_node_attr(
    state: &mut EditorState,
    history: &mut History,
    node_pos: usize,
    expected_type: &str,
    attr: &str,
    value: Value,
) -> bool {
    if state
        .doc()
        .node_at(node_pos)
        .is_none_or(|n| n.type_name() != expected_type)
    {
        return false;
    }
    let mut edit = Transform::new(state.doc().clone());
    if edit
        .step(Step::Attr(AttrStep {
            pos: node_pos,
            attr: attr.into(),
            value,
        }))
        .is_err()
    {
        return false;
    }
    commit_transform(state, history, edit, None, true)
}

fn insert_hard_break(
    state: &mut EditorState,
    history: &mut History,
    from: usize,
    to: usize,
) -> bool {
    let Some(br) = empty_node(state.schema(), "hard_break") else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    edit.replace_range_with(from, to, br);
    commit_transform(state, history, edit, Some(from + 1), false)
}

fn replace_empty_or_insert_after(
    edit: &mut Transform,
    block_pos: usize,
    slice: Slice,
    require_paragraph: bool,
) -> Option<usize> {
    let block_node = edit.doc().node_at(block_pos)?;
    let can_replace = block_node.content_size() == 0
        && (!require_paragraph || block_node.type_name() == "paragraph");
    let (from, to) = if can_replace {
        (block_pos, block_pos + block_node.node_size())
    } else {
        let after = block_pos + block_node.node_size();
        (after, after)
    };
    edit.replace(from, Some(to), Some(slice));
    Some(from)
}

fn block_pos_and_node(doc: &Node, block_index: usize) -> Option<(usize, &Node)> {
    let mut pos = 0usize;
    for i in 0..doc.child_count() {
        let child = doc.child(i)?;
        if i == block_index {
            return Some((pos, child));
        }
        pos += child.node_size();
    }
    None
}

pub fn apply_undo(state: &mut EditorState, history: &mut History) -> bool {
    if let Ok(Some(next)) = history.undo(state) {
        *state = next;
        return true;
    }
    false
}

pub fn apply_redo(state: &mut EditorState, history: &mut History) -> bool {
    if let Ok(Some(next)) = history.redo(state) {
        *state = next;
        return true;
    }
    false
}

pub fn active_marks(state: &EditorState) -> Vec<MarkKind> {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return Vec::new();
    };

    if bounds.start == bounds.end {
        let cursor_marks = state.stored_marks().map(<[_]>::to_vec).unwrap_or_else(|| {
            state
                .doc()
                .resolve(bounds.start)
                .map(|r| r.marks())
                .unwrap_or_default()
        });
        return MarkKind::ALL
            .iter()
            .copied()
            .filter(|kind| cursor_marks.iter().any(|m| m.type_name() == kind.as_str()))
            .collect();
    }

    MarkKind::ALL
        .iter()
        .copied()
        .filter(|kind| {
            let mut found = false;
            state.doc().nodes_between(
                bounds.start,
                bounds.end,
                &mut |node, _, _, _| {
                    if node.marks().iter().any(|m| m.type_name() == kind.as_str()) {
                        found = true;
                    }
                    !found
                },
                0,
            );
            found
        })
        .collect()
}

pub fn selected_plain_text(state: &EditorState) -> String {
    let Ok(bounds) = state.selection().bounds(state.doc()) else {
        return String::new();
    };
    if bounds.start >= bounds.end {
        return String::new();
    }
    let Ok(slice) = state.doc().slice(bounds.start..bounds.end, false) else {
        return String::new();
    };
    (0..slice.content().child_count())
        .filter_map(|i| slice.content().child(i))
        .map(|child| {
            child
                .text()
                .map(str::to_owned)
                .unwrap_or_else(|| block_plain_text(child))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn single_node_slice(node: Node) -> Slice {
    Slice::new(Fragment::from_array(vec![node]), 0, 0)
}

fn exit_trailing_break_to_paragraph(
    state: &mut EditorState,
    history: &mut History,
    block_pos: usize,
    parent_node_size: usize,
    cursor_pos: usize,
) -> bool {
    let Some(para) = empty_node(state.schema(), "paragraph") else {
        return false;
    };
    let mut edit = Transform::new(state.doc().clone());
    edit.delete(cursor_pos - 1, cursor_pos);
    let insert_at = block_pos + parent_node_size - 1;
    edit.replace(insert_at, Some(insert_at), Some(single_node_slice(para)));
    commit_transform(state, history, edit, Some(insert_at + 1), true)
}

fn empty_node(schema: &Schema, name: &str) -> Option<Node> {
    Some(Node::element(
        schema.node_type(name)?,
        json!({}),
        Fragment::default(),
        MarkSet::default(),
    ))
}

fn divider_slice(schema: &Schema) -> Option<Slice> {
    let hr = empty_node(schema, "horizontal_rule")?;
    let para = empty_node(schema, "paragraph")?;
    Some(Slice::new(Fragment::from_array(vec![hr, para]), 0, 0))
}

fn commit_transform(
    state: &mut EditorState,
    history: &mut History,
    edit: Transform,
    near_selection: Option<usize>,
    close_history: bool,
) -> bool {
    let mut tr = state.transaction();
    for step in edit.steps() {
        if tr.step(step.clone()).is_err() {
            return false;
        }
    }
    if let Some(pos) = near_selection {
        let _ = tr.set_selection(Selection::near(tr.doc(), pos));
    }
    if close_history {
        tr.close_history();
    }
    commit(state, history, tr)
}

fn commit(state: &mut EditorState, history: &mut History, tr: prosemirror_rs::Transaction) -> bool {
    if let Ok(next) = history.apply(state, tr) {
        *state = next;
        return true;
    }
    false
}

fn next_heading_id(state: &EditorState) -> String {
    format!("h-{}", state.doc().child_count() + 1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{doc_to_markdown, empty_doc, typespace_schema};

    #[test]
    fn markdown_shortcuts_transform_blocks_and_undo_cleanly() {
        let schema = typespace_schema();
        let mut state = EditorState::new(schema, &empty_doc(), None).unwrap();
        let mut history = History::default();

        assert!(apply_insert_text(&mut state, &mut history, "#"));
        assert!(apply_insert_text(&mut state, &mut history, " "));
        assert_eq!(state.doc().child(0).unwrap().type_name(), "heading");
        assert!(apply_insert_text(&mut state, &mut history, "Hello GPUI"));

        assert!(apply_enter(&mut state, &mut history, false, false));
        assert!(apply_insert_text(&mut state, &mut history, "[]"));
        assert!(apply_insert_text(&mut state, &mut history, " "));
        assert_eq!(state.doc().child(1).unwrap().type_name(), "checklist_item");
        assert!(apply_insert_text(&mut state, &mut history, "Ship native demo"));

        let checklist_pos = state.doc().child(0).unwrap().node_size();
        assert!(apply_toggle_checklist(&mut state, &mut history, checklist_pos));
        assert_eq!(
            state.doc().child(1).unwrap().attrs().get("checked"),
            Some(&json!(true))
        );

        let md = doc_to_markdown("Demo", &state.doc().to_json());
        assert!(md.contains("# Demo"));
        assert!(md.contains("# Hello GPUI"));
        assert!(md.contains("- [x] Ship native demo"));

        assert!(apply_undo(&mut state, &mut history));
        assert_eq!(
            state.doc().child(1).unwrap().attrs().get("checked"),
            Some(&json!(false))
        );
    }

    #[test]
    fn slash_command_inserts_callout_and_strips_query() {
        let schema = typespace_schema();
        let mut state = EditorState::new(schema, &empty_doc(), None).unwrap();
        let mut history = History::default();

        assert!(apply_insert_text(&mut state, &mut history, "/cal"));
        let (start, end, q) = crate::editor::blocks::detect_slash_query(&state).unwrap();
        assert_eq!(q, "cal");
        assert!(apply_slash_option(
            &mut state,
            &mut history,
            start..end,
            SlashBlockOption::Callout
        ));
        assert_eq!(state.doc().child(0).unwrap().type_name(), "callout");
        assert_eq!(state.doc().child(0).unwrap().content_size(), 0);
    }

    #[test]
    fn double_enter_exits_callout_and_code_block_cleanly() {
        let schema = typespace_schema();
        let mut state = EditorState::new(schema, &empty_doc(), None).unwrap();
        let mut history = History::default();

        // Callout: 1st Enter inserts hard_break, 2nd Enter exits into a new paragraph
        assert!(apply_insert_text(&mut state, &mut history, "/callout"));
        let (s, e, _) = crate::editor::blocks::detect_slash_query(&state).unwrap();
        assert!(apply_slash_option(&mut state, &mut history, s..e, SlashBlockOption::Callout));
        assert!(apply_insert_text(&mut state, &mut history, "Note line"));
        assert!(apply_enter(&mut state, &mut history, false, false));
        assert_eq!(state.doc().child_count(), 1);
        assert!(apply_enter(&mut state, &mut history, false, false));
        assert_eq!(state.doc().child_count(), 2);
        assert_eq!(state.doc().child(0).unwrap().type_name(), "callout");
        assert_eq!(state.doc().child(1).unwrap().type_name(), "paragraph");

        // Code block: 1st Enter adds \n, 2nd Enter strips \n and exits to paragraph
        assert!(apply_insert_text(&mut state, &mut history, "```"));
        assert_eq!(state.doc().child(1).unwrap().type_name(), "code_block");
        assert!(apply_insert_text(&mut state, &mut history, "let x = 1;"));
        assert!(apply_enter(&mut state, &mut history, false, false));
        assert_eq!(state.doc().child_count(), 2);
        assert!(apply_enter(&mut state, &mut history, false, false));
        assert_eq!(state.doc().child_count(), 3);
        assert_eq!(state.doc().child(2).unwrap().type_name(), "paragraph");
    }

    #[test]
    fn arrow_down_appends_paragraph_and_image_block_supports_resize_and_delete() {
        let schema = typespace_schema();
        let mut state = EditorState::new(schema, &empty_doc(), None).unwrap();
        let mut history = History::default();

        assert!(apply_insert_text(&mut state, &mut history, "```"));
        assert_eq!(state.doc().child_count(), 1);
        assert!(apply_append_paragraph_at_end(&mut state, &mut history));
        assert_eq!(state.doc().child_count(), 2);
        assert_eq!(state.doc().child(1).unwrap().type_name(), "paragraph");

        assert!(apply_insert_image(&mut state, &mut history, "/tmp/demo.png", "Demo", None));
        assert_eq!(state.doc().child(1).unwrap().type_name(), "image_block");
        let img_pos = state.doc().child(0).unwrap().node_size();
        assert!(apply_set_image_width(&mut state, &mut history, img_pos, 75));
        assert_eq!(
            state.doc().child(1).unwrap().attrs().get("widthPct"),
            Some(&json!(75))
        );
        assert!(apply_set_image_caption(&mut state, &mut history, img_pos, "Updated"));
        assert_eq!(
            state.doc().child(1).unwrap().attrs().get("caption"),
            Some(&json!("Updated"))
        );
        assert!(apply_set_image_src(&mut state, &mut history, img_pos, ""));
        assert_eq!(
            state.doc().child(1).unwrap().attrs().get("src"),
            Some(&json!(""))
        );
        assert!(apply_delete_block_at(&mut state, &mut history, 1));
        assert_eq!(state.doc().child(1).unwrap().type_name(), "paragraph");
    }

    #[test]
    fn slash_block_options_match_block_registry_contract() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ContractBlockRegistry {
            version: u32,
            blocks: Vec<ContractBlockEntry>,
            turn_into_ids: Vec<String>,
        }

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct ContractBlockEntry {
            id: String,
            node_type: String,
            label: String,
            short_label: String,
            icon: String,
            shortcut_hint: String,
            turn_into: bool,
        }

        let contract: ContractBlockRegistry =
            serde_json::from_str(BLOCK_REGISTRY_JSON).expect("valid block-registry.json");
        assert_eq!(contract.version, 1);
        assert_eq!(SlashBlockOption::ALL.len(), contract.blocks.len());

        for (&option, expected) in SlashBlockOption::ALL.iter().zip(&contract.blocks) {
            assert_eq!(option.id(), expected.id);
            assert_eq!(option.node_type(), expected.node_type);
            assert_eq!(option.label(), expected.label);
            assert_eq!(option.short_label(), expected.short_label);
            assert_eq!(option.shortcut(), expected.shortcut_hint);
            assert_eq!(option.supports_turn_into(), expected.turn_into);
            assert_eq!(option.descriptor().icon, expected.icon);

            let expected_icon = match expected.icon.as_str() {
                "paragraph" => Icon::Paragraph,
                "heading1" => Icon::Heading1,
                "heading2" => Icon::Heading2,
                "checklist" => Icon::Checklist,
                "callout" => Icon::Callout,
                "blockquote" => Icon::Blockquote,
                "code" => Icon::Code,
                "divider" => Icon::Divider,
                "image" => Icon::Image,
                other => panic!("unexpected icon '{other}' in block-registry.json"),
            };
            assert_eq!(option.icon(), expected_icon);
        }

        let turn_into_ids: Vec<&str> = SlashBlockOption::TURN_INTO
            .iter()
            .map(|opt| opt.id())
            .collect();
        let expected_turn_into: Vec<&str> = contract
            .turn_into_ids
            .iter()
            .map(String::as_str)
            .collect();
        assert_eq!(turn_into_ids, expected_turn_into);
    }
}
