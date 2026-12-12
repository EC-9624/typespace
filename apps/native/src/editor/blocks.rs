use std::ops::Range;

use gpui::{
    FontStyle, FontWeight, HighlightStyle, SharedString, StrikethroughStyle, UnderlineStyle, px,
};
use prosemirror_rs::model::Node;
use prosemirror_rs::EditorState;
use serde_json::Value;

use crate::text_input::{byte_to_utf16, utf16_to_byte};
use crate::theme::ThemePalette;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MarkKind {
    Bold,
    Italic,
    Underline,
    Strike,
    Code,
    Highlight,
    Link,
}

impl MarkKind {
    pub const ALL: &'static [Self] = &[
        Self::Bold,
        Self::Italic,
        Self::Underline,
        Self::Strike,
        Self::Code,
        Self::Highlight,
        Self::Link,
    ];

    pub const FORMAT_BAR: &'static [Self] = &[
        Self::Bold,
        Self::Italic,
        Self::Underline,
        Self::Strike,
        Self::Code,
        Self::Highlight,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Bold => "bold",
            Self::Italic => "italic",
            Self::Underline => "underline",
            Self::Strike => "strike",
            Self::Code => "code",
            Self::Highlight => "highlight",
            Self::Link => "link",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name {
            "bold" => Some(Self::Bold),
            "italic" => Some(Self::Italic),
            "underline" => Some(Self::Underline),
            "strike" => Some(Self::Strike),
            "code" => Some(Self::Code),
            "highlight" => Some(Self::Highlight),
            "link" => Some(Self::Link),
            _ => None,
        }
    }

    pub const fn short_label(self) -> &'static str {
        match self {
            Self::Bold => "B",
            Self::Italic => "I",
            Self::Underline => "U",
            Self::Strike => "S",
            Self::Code => "</>",
            Self::Highlight => "Hi",
            Self::Link => "Link",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BlockKind {
    Paragraph,
    Heading { level: u8 },
    Blockquote,
    Callout,
    ChecklistItem { checked: bool },
    CodeBlock { language: String },
    HorizontalRule,
    ImageBlock {
        src: SharedString,
        caption: SharedString,
        width_pct: u8,
    },
}

impl BlockKind {
    pub fn is_textblock(&self) -> bool {
        !matches!(self, Self::HorizontalRule | Self::ImageBlock { .. })
    }

    pub const fn label(&self) -> &'static str {
        match self {
            Self::Paragraph => "Paragraph",
            Self::Heading { level: 2 } => "Heading 2",
            Self::Heading { .. } => "Heading 1",
            Self::Blockquote => "Quote",
            Self::Callout => "Callout",
            Self::ChecklistItem { .. } => "Checklist",
            Self::CodeBlock { .. } => "Code Block",
            Self::HorizontalRule => "Divider",
            Self::ImageBlock { .. } => "Image",
        }
    }
}

#[derive(Clone, Debug)]
pub struct LinkSpan {
    pub doc_range: Range<usize>,
    pub href: String,
}

#[derive(Clone, Debug)]
pub struct BlockRow {
    pub index: usize,
    pub kind: BlockKind,
    /// Document position of the block's opening token.
    pub node_pos: usize,
    /// Document position of the first UTF-16 unit inside the block (`node_pos + 1`).
    pub content_start: usize,
    /// Document position right after the last UTF-16 unit inside the block.
    pub content_end: usize,
    /// Rendered UTF-8 text of the block (`hard_break` represented as `\n`).
    /// Stored as `SharedString` (`Arc<str>`) for O(1) cloning during GPUI `render`.
    pub text: SharedString,
    pub highlights: Vec<(Range<usize>, HighlightStyle)>,
    pub mono_ranges: Vec<(Range<usize>, SharedString)>,
    pub links: Vec<LinkSpan>,
}

impl BlockRow {
    pub fn doc_pos_for_byte(&self, byte: usize) -> usize {
        self.content_start + byte_to_utf16(&self.text, byte)
    }

    pub fn byte_for_doc_pos(&self, doc_pos: usize) -> usize {
        let local_u16 = doc_pos
            .saturating_sub(self.content_start)
            .min(self.content_end.saturating_sub(self.content_start));
        utf16_to_byte(&self.text, local_u16)
    }

    pub fn contains_doc_pos(&self, doc_pos: usize) -> bool {
        doc_pos >= self.content_start && doc_pos <= self.content_end
    }
}

/// Extract all top-level blocks from a `prosemirror-rs` document along with
/// GPUI `HighlightStyle` runs and exact UTF-16 <-> UTF-8 coordinate maps.
pub fn extract_blocks(state: &EditorState, palette: ThemePalette) -> Vec<BlockRow> {
    let doc = state.doc();
    let mut rows = Vec::with_capacity(doc.child_count());
    let mut node_pos = 0usize;

    for index in 0..doc.child_count() {
        let Some(node) = doc.child(index) else {
            continue;
        };
        let node_size = node.node_size();
        let kind = classify_block(node);
        let content_start = if kind.is_textblock() {
            node_pos + 1
        } else {
            node_pos
        };
        let content_end = if kind.is_textblock() {
            node_pos + node_size.saturating_sub(1)
        } else {
            node_pos + node_size
        };

        let mut text = String::new();
        let mut highlights = Vec::new();
        let mut mono_ranges = Vec::new();
        let mut links = Vec::new();

        if kind.is_textblock() {
            let checked_strike = matches!(kind, BlockKind::ChecklistItem { checked: true });
            let mut local_u16 = 0usize;

            for child_idx in 0..node.child_count() {
                let Some(child) = node.child(child_idx) else {
                    continue;
                };
                if child.type_name() == "hard_break" {
                    text.push('\n');
                    local_u16 += 1;
                    continue;
                }
                let Some(slice) = child.text() else {
                    local_u16 += child.node_size();
                    continue;
                };

                let byte_start = text.len();
                text.push_str(slice);
                let byte_end = text.len();
                let u16_len = slice.encode_utf16().count();
                let doc_start = content_start + local_u16;
                let doc_end = doc_start + u16_len;
                local_u16 += u16_len;

                let mut style = HighlightStyle::default();
                let mut has_style = false;
                let mut is_code = false;

                for mark in child.marks().iter() {
                    match MarkKind::from_name(mark.type_name()) {
                        Some(MarkKind::Bold) => {
                            style.font_weight = Some(FontWeight::BOLD);
                            has_style = true;
                        }
                        Some(MarkKind::Italic) => {
                            style.font_style = Some(FontStyle::Italic);
                            has_style = true;
                        }
                        Some(MarkKind::Underline) => {
                            style.underline = Some(UnderlineStyle {
                                thickness: px(1.),
                                color: None,
                                wavy: false,
                            });
                            has_style = true;
                        }
                        Some(MarkKind::Strike) => {
                            style.strikethrough = Some(StrikethroughStyle {
                                thickness: px(1.),
                                color: None,
                            });
                            has_style = true;
                        }
                        Some(MarkKind::Code) => {
                            style.color = Some(palette.accent);
                            style.background_color = Some(palette.code_bg);
                            is_code = true;
                            has_style = true;
                        }
                        Some(MarkKind::Highlight) => {
                            style.background_color = Some(palette.highlight);
                            has_style = true;
                        }
                        Some(MarkKind::Link) => {
                            let href = mark
                                .attrs()
                                .get("href")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_owned();
                            style.color = Some(palette.accent);
                            style.underline = Some(UnderlineStyle {
                                thickness: px(1.),
                                color: Some(palette.accent),
                                wavy: false,
                            });
                            links.push(LinkSpan {
                                doc_range: doc_start..doc_end,
                                href,
                            });
                            has_style = true;
                        }
                        None => {}
                    }
                }

                if checked_strike {
                    style.color = Some(palette.ink_muted);
                    style.strikethrough = Some(StrikethroughStyle {
                        thickness: px(1.),
                        color: Some(palette.ink_muted),
                    });
                    has_style = true;
                }

                if has_style {
                    highlights.push((byte_start..byte_end, style));
                }
                if is_code {
                    mono_ranges.push((byte_start..byte_end, palette.mono_font().into()));
                }
            }
        }

        rows.push(BlockRow {
            index,
            kind,
            node_pos,
            content_start,
            content_end,
            text: text.into(),
            highlights,
            mono_ranges,
            links,
        });

        node_pos += node_size;
    }

    rows
}

fn classify_block(node: &Node) -> BlockKind {
    match node.type_name() {
        "heading" => {
            let level = node
                .attrs()
                .get("level")
                .and_then(Value::as_u64)
                .and_then(|n| u8::try_from(n).ok())
                .unwrap_or(1);
            BlockKind::Heading { level }
        }
        "blockquote" => BlockKind::Blockquote,
        "callout" => BlockKind::Callout,
        "checklist_item" => {
            let checked = node
                .attrs()
                .get("checked")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            BlockKind::ChecklistItem { checked }
        }
        "code_block" => {
            let language = node
                .attrs()
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("Text")
                .to_owned();
            BlockKind::CodeBlock { language }
        }
        "horizontal_rule" => BlockKind::HorizontalRule,
        "image_block" => {
            let src = node
                .attrs()
                .get("src")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let caption = node
                .attrs()
                .get("caption")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let width_pct = node
                .attrs()
                .get("widthPct")
                .and_then(Value::as_u64)
                .and_then(|n| u8::try_from(n).ok())
                .filter(|&w| (20..=100).contains(&w))
                .unwrap_or(100);
            BlockKind::ImageBlock {
                src: src.into(),
                caption: caption.into(),
                width_pct,
            }
        }
        _ => BlockKind::Paragraph,
    }
}

/// Flatten a block's inline text (`hard_break` mapped to `\n`).
pub fn block_plain_text(node: &Node) -> String {
    let mut out = String::new();
    for i in 0..node.child_count() {
        if let Some(child) = node.child(i) {
            if let Some(txt) = child.text() {
                out.push_str(txt);
            } else if child.type_name() == "hard_break" {
                out.push('\n');
            }
        }
    }
    out
}

/// Return the text inside `node` before `local_u16` UTF-16 code units.
pub fn block_text_before(node: &Node, local_u16: usize) -> String {
    let full = block_plain_text(node);
    let byte = utf16_to_byte(&full, local_u16);
    full[..byte].to_owned()
}

/// Detect whether the current cursor is typing a `/query` slash command at the
/// start of a block (or after whitespace).
pub fn detect_slash_query(state: &EditorState) -> Option<(usize, usize, String)> {
    let prosemirror_rs::Selection::Text { anchor, head } = state.selection() else {
        return None;
    };
    if anchor != head {
        return None;
    }
    let resolved = state.doc().resolve(head).ok()?;
    if resolved.depth() == 0 || resolved.parent().type_name() == "code_block" {
        return None;
    }
    let start_pos = resolved.start(resolved.depth());
    let before = block_text_before(resolved.parent(), head.saturating_sub(start_pos));
    let slash_byte = before.rfind('/')?;
    if slash_byte > 0 && !before[..slash_byte].chars().next_back()?.is_whitespace() {
        return None;
    }
    let query = &before[slash_byte + 1..];
    if query.chars().any(char::is_whitespace) || query.len() > 24 {
        return None;
    }
    let slash_u16 = byte_to_utf16(&before, slash_byte);
    Some((start_pos + slash_u16, head, query.to_owned()))
}
