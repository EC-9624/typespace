pub mod blocks;
pub mod commands;
mod image_view;
mod media;
mod overlays;
mod view;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;

use gpui::{prelude::*, *};
use prosemirror_rs::{EditorState, History, Selection};
use serde_json::Value;

use crate::editor::blocks::{
    BlockKind, BlockRow, LinkSpan, MarkKind, detect_slash_query, extract_blocks,
};
use crate::editor::commands::{
    SlashBlockOption, active_marks, apply_append_paragraph_at_end, apply_backspace,
    apply_convert_block_at, apply_delete_block_at, apply_delete_forward, apply_duplicate_block_at,
    apply_enter, apply_insert_image, apply_insert_slash_below, apply_insert_text, apply_move_block,
    apply_move_block_to, apply_redo, apply_remove_link_in_range, apply_set_link,
    apply_slash_option, apply_tab_in_code_block, apply_toggle_checklist, apply_toggle_mark,
    apply_undo, selected_plain_text,
};
use crate::editor::media::ImageResizeState;
use crate::editor::view::{BlockRenderCtx, GutterRenderProps};
use crate::schema::{empty_doc, typespace_schema};
use crate::sync::media::MediaClient;
use typespace_ui::{
    TextInput, TextInputEvent, ThemePalette, byte_to_utf16, step_offset, utf16_to_byte,
    word_bounds_at,
};

#[derive(Clone, Debug)]
pub enum EditorEvent {
    DocChanged(Value),
    FocusTitleRequested,
}

#[derive(Clone)]
pub(super) struct BlockLayoutEntry {
    pub layout: TextLayout,
    pub bounds: Bounds<Pixels>,
}

pub(super) type LayoutCache = Rc<RefCell<BTreeMap<usize, BlockLayoutEntry>>>;
pub(super) type RowBoundsCache = Rc<RefCell<BTreeMap<usize, Bounds<Pixels>>>>;

/// Mutually-exclusive inline text inputs hosted inside `ProseEditor`.
pub(super) enum InlineInput {
    Link {
        input: Entity<TextInput>,
        _sub: Subscription,
    },
    ImageUrl {
        node_pos: usize,
        input: Entity<TextInput>,
        _sub: Subscription,
    },
    ImageCaption {
        node_pos: usize,
        input: Entity<TextInput>,
        _sub: Subscription,
    },
}

impl InlineInput {
    fn input(&self) -> &Entity<TextInput> {
        match self {
            Self::Link { input, .. }
            | Self::ImageUrl { input, .. }
            | Self::ImageCaption { input, .. } => input,
        }
    }
}

/// Gliding Block Gutter tracking & animation state.
struct GutterState {
    hovered_block: Option<usize>,
    from_y: Pixels,
    to_y: Pixels,
    anim_seq: u64,
    initialized: bool,
}

impl Default for GutterState {
    fn default() -> Self {
        Self {
            hovered_block: None,
            from_y: px(6.),
            to_y: px(6.),
            anim_seq: 0,
            initialized: false,
        }
    }
}

impl GutterState {
    fn reset(&mut self) {
        self.hovered_block = None;
        self.initialized = false;
    }

    fn sync_target(
        &mut self,
        target_block: Option<usize>,
        rows: &[BlockRow],
        row_bounds: &RowBoundsCache,
        canvas_top: Pixels,
    ) -> Option<(usize, &'static str)> {
        let idx = target_block?;
        let row = rows.get(idx)?;
        if let Some(next_y) = row_bounds
            .borrow()
            .get(&idx)
            .map(|b| (b.origin.y - canvas_top) + view::gutter_top_offset(&row.kind))
        {
            if !self.initialized {
                self.from_y = next_y;
                self.to_y = next_y;
                self.initialized = true;
            } else if (f32::from(next_y) - f32::from(self.to_y)).abs() > 0.5 {
                self.from_y = self.to_y;
                self.to_y = next_y;
                self.anim_seq += 1;
            }
        }
        Some((idx, row.kind.label()))
    }
}

/// Native GPU-accelerated ProseMirror editor entity backed by `prosemirror-rs`.
pub struct ProseEditor {
    state: EditorState,
    history: History,
    rows: Vec<BlockRow>,
    layouts: LayoutCache,
    row_bounds: RowBoundsCache,
    canvas_bounds: Rc<Cell<Bounds<Pixels>>>,
    grip_bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
    focus: FocusHandle,
    dragging: bool,
    image_resize: Option<ImageResizeState>,
    gutter: GutterState,
    palette: ThemePalette,
    slash_index: usize,
    slash_dismissed_at: Option<usize>,
    bubble_dismissed: bool,
    block_menu_index: Option<usize>,
    inline_input: Option<InlineInput>,
    pub(super) media_client: Option<Arc<MediaClient>>,
    pub(super) active_page_id: Option<String>,
    pub(super) media_resolved: HashMap<String, PathBuf>,
    pub(super) media_in_flight: HashSet<String>,
    pub(super) media_failed: HashSet<String>,
}

impl EventEmitter<EditorEvent> for ProseEditor {}

impl Focusable for ProseEditor {
    fn focus_handle(&self, _cx: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl ProseEditor {
    pub fn new(
        doc: &Value,
        palette: ThemePalette,
        media_client: Option<Arc<MediaClient>>,
        active_page_id: Option<String>,
        cx: &mut Context<Self>,
    ) -> Self {
        let schema = typespace_schema();
        let state = EditorState::new(schema.clone(), doc, None)
            .or_else(|_| EditorState::new(schema, &empty_doc(), None))
            .expect("valid ProseMirror document");
        let rows = extract_blocks(&state, palette);
        let mut editor = Self {
            state,
            history: History::default(),
            rows,
            layouts: Rc::new(RefCell::new(BTreeMap::new())),
            row_bounds: Rc::new(RefCell::new(BTreeMap::new())),
            canvas_bounds: Rc::new(Cell::new(Bounds::default())),
            grip_bounds: Rc::new(Cell::new(None)),
            focus: cx.focus_handle().tab_stop(true),
            dragging: false,
            image_resize: None,
            gutter: GutterState::default(),
            palette,
            slash_index: 0,
            slash_dismissed_at: None,
            bubble_dismissed: false,
            block_menu_index: None,
            inline_input: None,
            media_client,
            active_page_id,
            media_resolved: HashMap::new(),
            media_in_flight: HashSet::new(),
            media_failed: HashSet::new(),
        };
        editor.ensure_media_cached_for_rows(cx);
        editor
    }

    pub fn set_active_page_id(&mut self, page_id: Option<String>) {
        self.active_page_id = page_id;
    }

    pub fn load_doc(&mut self, doc: &Value, cx: &mut Context<Self>) {
        if let Ok(state) = EditorState::new(typespace_schema(), doc, None) {
            self.state = state;
            self.history = History::default();
            self.layouts.borrow_mut().clear();
            self.row_bounds.borrow_mut().clear();
            self.gutter.reset();
            self.image_resize = None;
            self.slash_index = 0;
            self.slash_dismissed_at = None;
            self.bubble_dismissed = false;
            self.block_menu_index = None;
            self.inline_input = None;
            self.media_failed.clear();
            self.rows = extract_blocks(&self.state, self.palette);
            self.ensure_media_cached_for_rows(cx);
            cx.notify();
        }
    }

    pub fn set_palette(&mut self, palette: ThemePalette, cx: &mut Context<Self>) {
        self.palette = palette;
        if let Some(inline) = &self.inline_input {
            inline.input().update(cx, |i, cx| i.set_palette(palette, cx));
        }
        self.rows = extract_blocks(&self.state, self.palette);
        cx.notify();
    }

    pub fn focus_start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.set_selection(Selection::near(self.state.doc(), 0), window, cx);
        window.focus(&self.focus, cx);
    }

    pub(super) fn prose_width(&self) -> Pixels {
        let measured = self.canvas_bounds.get().size.width;
        if measured > px(120.) {
            (measured - px(44.)).max(px(280.))
        } else {
            px(680.)
        }
    }

    pub(super) fn finish_edit(&mut self, changed: bool, cx: &mut Context<Self>) {
        if changed {
            self.rows = extract_blocks(&self.state, self.palette);
            let row_count = self.rows.len();
            self.layouts.borrow_mut().retain(|&idx, _| idx < row_count);
            self.row_bounds
                .borrow_mut()
                .retain(|&idx, _| idx < row_count);
            self.bubble_dismissed = false;
            self.ensure_media_cached_for_rows(cx);
            cx.emit(EditorEvent::DocChanged(self.state.doc().to_json()));
            cx.notify();
        }
    }

    pub(super) fn apply_edit(
        &mut self,
        f: impl FnOnce(&mut EditorState, &mut History) -> bool,
        cx: &mut Context<Self>,
    ) -> bool {
        let changed = f(&mut self.state, &mut self.history);
        self.finish_edit(changed, cx);
        changed
    }

    fn apply_block_edit(
        &mut self,
        f: impl FnOnce(&mut EditorState, &mut History) -> bool,
        cx: &mut Context<Self>,
    ) -> bool {
        self.block_menu_index = None;
        self.apply_edit(f, cx)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn open_inline_input(
        &mut self,
        id: &'static str,
        placeholder: &'static str,
        initial: String,
        font_size: Pixels,
        window: &mut Window,
        cx: &mut Context<Self>,
        on_submit: impl Fn(&mut Self, String, &mut Window, &mut Context<Self>) + 'static,
        build_state: impl FnOnce(Entity<TextInput>, Subscription) -> InlineInput,
    ) {
        let palette = self.palette;
        let input = cx.new(|cx| {
            TextInput::new(
                id,
                placeholder,
                initial,
                font_size,
                FontWeight::NORMAL,
                palette,
                cx,
            )
        });
        let sub = cx.subscribe_in(&input, window, move |this, input, event, window, cx| {
            match event {
                TextInputEvent::Submit => {
                    let text = input.read(cx).text().to_owned();
                    on_submit(this, text, window, cx);
                }
                TextInputEvent::Escape => this.cancel_inline_input(window, cx),
                _ => {}
            }
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.inline_input = Some(build_state(input, sub));
        cx.notify();
    }

    pub fn cancel_inline_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.inline_input.take().is_some() {
            window.focus(&self.focus, cx);
            cx.notify();
        }
    }

    fn set_selection(&mut self, sel: Selection, window: &Window, cx: &mut Context<Self>) {
        let mut tr = self.state.transaction();
        if tr.set_selection(sel).is_ok()
            && let Ok(next) = self.history.apply(&self.state, tr)
        {
            self.state = next;
            self.bubble_dismissed = false;
            self.block_menu_index = None;
            self.slash_index = 0;
            window.notify_text_selection_changed(&self.focus);
            cx.notify();
        }
    }

    fn selection_endpoints(&self) -> (usize, usize) {
        match self.state.selection() {
            Selection::Text { anchor, head } => (anchor, head),
            _ => self
                .state
                .selection()
                .bounds(self.state.doc())
                .map(|r| (r.start, r.end))
                .unwrap_or((1, 1)),
        }
    }

    fn active_row(&self) -> Option<&BlockRow> {
        let (_, head) = self.selection_endpoints();
        self.rows.iter().find(|r| r.contains_doc_pos(head))
    }

    fn active_slash(&self) -> Option<(Range<usize>, Vec<SlashBlockOption>)> {
        let (start, end, query) = detect_slash_query(&self.state)?;
        if self.slash_dismissed_at == Some(start) {
            return None;
        }
        let filtered = SlashBlockOption::ALL
            .iter()
            .copied()
            .filter(|opt| opt.matches(&query))
            .collect();
        Some((start..end, filtered))
    }

    fn active_link_at_cursor(&self) -> Option<LinkSpan> {
        let (anchor, head) = self.selection_endpoints();
        if anchor != head {
            return None;
        }
        self.active_row()?
            .links
            .iter()
            .find(|l| head >= l.doc_range.start && head <= l.doc_range.end)
            .cloned()
    }

    pub fn set_hovered_block(&mut self, row_index: usize, hovered: bool, cx: &mut Context<Self>) {
        if hovered && self.gutter.hovered_block != Some(row_index) {
            self.gutter.hovered_block = Some(row_index);
            cx.notify();
        }
    }

    pub fn set_slash_index(&mut self, idx: usize, cx: &mut Context<Self>) {
        if self.slash_index != idx {
            self.slash_index = idx;
            cx.notify();
        }
    }

    pub fn pick_slash_option(
        &mut self,
        range: Range<usize>,
        option: SlashBlockOption,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let changed = if option == SlashBlockOption::Image {
            apply_insert_image(&mut self.state, &mut self.history, "", "", Some(range))
        } else {
            apply_slash_option(&mut self.state, &mut self.history, range, option)
        };
        if changed {
            self.slash_index = 0;
            self.slash_dismissed_at = None;
            self.finish_edit(true, cx);
            window.focus(&self.focus, cx);
        }
    }

    pub fn toggle_mark(&mut self, mark: MarkKind, cx: &mut Context<Self>) {
        self.apply_edit(|s, h| apply_toggle_mark(s, h, mark), cx);
    }

    pub fn toggle_checklist(&mut self, node_pos: usize, cx: &mut Context<Self>) {
        self.apply_edit(|s, h| apply_toggle_checklist(s, h, node_pos), cx);
    }

    pub fn remove_link(&mut self, range: Range<usize>, cx: &mut Context<Self>) {
        self.apply_edit(|s, h| apply_remove_link_in_range(s, h, range), cx);
    }

    pub fn toggle_block_menu(&mut self, block_index: usize, cx: &mut Context<Self>) {
        self.block_menu_index = (self.block_menu_index != Some(block_index)).then_some(block_index);
        cx.notify();
    }

    pub fn insert_slash_below(
        &mut self,
        block_index: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.apply_block_edit(|s, h| apply_insert_slash_below(s, h, block_index), cx) {
            self.slash_index = 0;
            self.slash_dismissed_at = None;
            window.focus(&self.focus, cx);
        }
    }

    pub fn convert_block(
        &mut self,
        block_index: usize,
        option: SlashBlockOption,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.apply_block_edit(|s, h| apply_convert_block_at(s, h, block_index, option), cx) {
            window.focus(&self.focus, cx);
        }
    }

    pub fn duplicate_block(&mut self, block_index: usize, cx: &mut Context<Self>) {
        self.apply_block_edit(|s, h| apply_duplicate_block_at(s, h, block_index), cx);
    }

    pub fn delete_block(&mut self, block_index: usize, cx: &mut Context<Self>) {
        self.apply_block_edit(|s, h| apply_delete_block_at(s, h, block_index), cx);
    }

    pub fn move_block_to(&mut self, from_index: usize, to_index: usize, cx: &mut Context<Self>) {
        self.apply_block_edit(|s, h| apply_move_block_to(s, h, from_index, to_index), cx);
    }

    pub fn open_link_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let initial = self
            .active_link_at_cursor()
            .map(|l| l.href)
            .unwrap_or_default();
        self.open_inline_input(
            "link-url-input",
            "https://example.com",
            initial,
            px(13.),
            window,
            cx,
            |this, href, window, cx| {
                this.inline_input = None;
                this.apply_edit(|s, h| apply_set_link(s, h, &href), cx);
                window.focus(&this.focus, cx);
            },
            |input, sub| InlineInput::Link { input, _sub: sub },
        );
    }

    fn caret_bounds(&self, doc_pos: usize) -> Option<Bounds<Pixels>> {
        let row = self.rows.iter().find(|r| r.contains_doc_pos(doc_pos))?;
        let layouts = self.layouts.borrow();
        let entry = layouts.get(&row.index)?;
        let lh = entry.layout.line_height().max(px(18.));
        let pt = if row.text.is_empty() {
            entry.bounds.origin
        } else {
            entry
                .layout
                .position_for_index(row.byte_for_doc_pos(doc_pos))
                .unwrap_or(entry.bounds.origin)
        };
        Some(Bounds::new(pt, size(px(2.), lh)))
    }

    fn selection_anchor_bounds(&self, range: &Range<usize>) -> Option<Bounds<Pixels>> {
        let row = self
            .rows
            .iter()
            .find(|r| r.contains_doc_pos(range.start))
            .or_else(|| self.active_row())?;
        let layouts = self.layouts.borrow();
        let entry = layouts.get(&row.index)?;
        let lh = entry.layout.line_height().max(px(18.));
        let a_byte = row.byte_for_doc_pos(range.start.max(row.content_start));
        let b_byte = row.byte_for_doc_pos(range.end.min(row.content_end));
        let a_pt = entry
            .layout
            .position_for_index(a_byte)
            .unwrap_or(entry.bounds.origin);
        let b_pt = entry.layout.position_for_index(b_byte).unwrap_or(a_pt);
        if a_pt.y == b_pt.y {
            let left = a_pt.x.min(b_pt.x);
            let width = (a_pt.x.max(b_pt.x) - left).max(px(2.));
            Some(Bounds::new(point(left, a_pt.y), size(width, lh)))
        } else {
            Some(Bounds::new(
                point(a_pt.x, a_pt.y),
                size((entry.bounds.right() - a_pt.x).max(px(24.)), lh),
            ))
        }
    }

    fn hit_test_doc_pos(&self, pos: Point<Pixels>) -> Option<(usize, usize)> {
        let layouts = self.layouts.borrow();
        let byte_at = |row: &BlockRow, entry: &BlockLayoutEntry, pt: Point<Pixels>| {
            if row.text.is_empty() {
                0
            } else {
                entry
                    .layout
                    .index_for_position(pt)
                    .unwrap_or_else(|nearest| nearest)
                    .min(row.text.len())
            }
        };

        for row in self.rows.iter().filter(|r| r.kind.is_textblock()) {
            if let Some(entry) = layouts.get(&row.index)
                && entry.bounds.contains(&pos)
            {
                return Some((row.index, row.doc_pos_for_byte(byte_at(row, entry, pos))));
            }
        }

        let (row, entry) = self
            .rows
            .iter()
            .filter(|r| r.kind.is_textblock())
            .filter_map(|r| Some((r, layouts.get(&r.index)?)))
            .min_by(|(_, a), (_, b)| {
                let da = (f32::from(pos.y) - f32::from(a.bounds.center().y)).abs();
                let db = (f32::from(pos.y) - f32::from(b.bounds.center().y)).abs();
                da.total_cmp(&db)
            })?;

        let clamped_y = pos.y.clamp(
            entry.bounds.top() + px(2.),
            (entry.bounds.bottom() - px(2.)).max(entry.bounds.top() + px(2.)),
        );
        let byte = byte_at(row, entry, point(pos.x, clamped_y));
        Some((row.index, row.doc_pos_for_byte(byte)))
    }

    fn clicked_below_last_block(&self, pos: Point<Pixels>) -> bool {
        let rows = self.row_bounds.borrow();
        let Some(bottom) = rows
            .values()
            .map(|b| b.bottom())
            .max_by(|a, b| f32::from(*a).total_cmp(&f32::from(*b)))
        else {
            return false;
        };
        pos.y > bottom + px(24.)
    }

    fn move_horizontal(
        &mut self,
        left: bool,
        word: bool,
        extend: bool,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let (anchor, head) = self.selection_endpoints();
        if !extend && anchor != head {
            let edge = if left { anchor.min(head) } else { anchor.max(head) };
            self.set_selection(Selection::cursor(edge), window, cx);
            return;
        }
        let Some(row_idx) = self.rows.iter().position(|r| r.contains_doc_pos(head)) else {
            return;
        };
        let row = &self.rows[row_idx];
        let next_pos = if left {
            if head > row.content_start {
                let byte = row.byte_for_doc_pos(head);
                row.doc_pos_for_byte(step_offset(&row.text, byte, true, word))
            } else {
                self.rows[..row_idx]
                    .iter()
                    .rev()
                    .find(|r| r.kind.is_textblock())
                    .map_or(head, |prev| prev.content_end)
            }
        } else if head < row.content_end {
            let byte = row.byte_for_doc_pos(head);
            row.doc_pos_for_byte(step_offset(&row.text, byte, false, word))
        } else {
            self.rows[row_idx + 1..]
                .iter()
                .find(|r| r.kind.is_textblock())
                .map_or(head, |next| next.content_start)
        };
        self.set_selection(selection_or_cursor(anchor, next_pos, extend), window, cx);
    }

    fn move_vertical(&mut self, down: bool, extend: bool, window: &Window, cx: &mut Context<Self>) {
        let (anchor, head) = self.selection_endpoints();
        let Some(row_idx) = self.rows.iter().position(|r| r.contains_doc_pos(head)) else {
            return;
        };
        let row = &self.rows[row_idx];
        let layouts = self.layouts.borrow();

        if let Some(entry) = layouts.get(&row.index)
            && !row.text.is_empty()
            && let Some(caret) = entry.layout.position_for_index(row.byte_for_doc_pos(head))
        {
            let lh = entry.layout.line_height();
            let target_y = if down { caret.y + lh * 1.5 } else { caret.y - lh * 0.5 };
            if target_y >= entry.bounds.top() && target_y < entry.bounds.bottom() {
                let next_byte = entry
                    .layout
                    .index_for_position(point(caret.x, target_y))
                    .unwrap_or_else(|n| n)
                    .min(row.text.len());
                let next_pos = row.doc_pos_for_byte(next_byte);
                if next_pos != head {
                    drop(layouts);
                    self.set_selection(selection_or_cursor(anchor, next_pos, extend), window, cx);
                    return;
                }
            }
        }

        let neighbor = if down {
            self.rows[row_idx + 1..].iter().find(|r| r.kind.is_textblock())
        } else {
            if row_idx == 0 && !extend {
                drop(layouts);
                cx.emit(EditorEvent::FocusTitleRequested);
                return;
            }
            self.rows[..row_idx].iter().rev().find(|r| r.kind.is_textblock())
        };

        let Some(target_row) = neighbor else {
            drop(layouts);
            if down && !extend {
                self.apply_edit(apply_append_paragraph_at_end, cx);
            }
            return;
        };

        let caret_x = layouts.get(&row.index).and_then(|e| {
            e.layout
                .position_for_index(row.byte_for_doc_pos(head))
                .map(|p| p.x)
        });
        let target_pos = if let (Some(x), Some(target_entry)) =
            (caret_x, layouts.get(&target_row.index))
            && !target_row.text.is_empty()
        {
            let y = if down {
                target_entry.bounds.top() + px(4.)
            } else {
                (target_entry.bounds.bottom() - px(4.)).max(target_entry.bounds.top() + px(2.))
            };
            let byte = target_entry
                .layout
                .index_for_position(point(x, y))
                .unwrap_or_else(|n| n)
                .min(target_row.text.len());
            target_row.doc_pos_for_byte(byte)
        } else if down {
            target_row.content_start
        } else {
            target_row.content_end
        };
        drop(layouts);
        self.set_selection(selection_or_cursor(anchor, target_pos, extend), window, cx);
    }

    fn move_line_edge(
        &mut self,
        start_edge: bool,
        extend: bool,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        let (anchor, _) = self.selection_endpoints();
        let Some(row) = self.active_row() else {
            return;
        };
        let target = if start_edge {
            row.content_start
        } else {
            row.content_end
        };
        self.set_selection(selection_or_cursor(anchor, target, extend), window, cx);
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        let mods = event.keystroke.modifiers;
        let cmd = mods.platform || mods.control;

        if let Some((range, options)) = self.active_slash() {
            match key {
                "down" if !options.is_empty() => {
                    self.slash_index = (self.slash_index + 1) % options.len();
                    cx.notify();
                    cx.stop_propagation();
                    return;
                }
                "up" if !options.is_empty() => {
                    self.slash_index = self.slash_index.checked_sub(1).unwrap_or(options.len() - 1);
                    cx.notify();
                    cx.stop_propagation();
                    return;
                }
                "enter" if !options.is_empty() => {
                    let chosen = options[self.slash_index.min(options.len() - 1)];
                    self.pick_slash_option(range, chosen, window, cx);
                    cx.stop_propagation();
                    return;
                }
                "escape" => {
                    self.slash_dismissed_at = Some(range.start);
                    cx.notify();
                    cx.stop_propagation();
                    return;
                }
                _ => {}
            }
        }

        if cmd && mods.alt && matches!(key, "up" | "down") {
            let (_, head) = self.selection_endpoints();
            if let Some(row_idx) = self.rows.iter().position(|r| r.contains_doc_pos(head))
                && self.apply_edit(|s, h| apply_move_block(s, h, row_idx, key == "up"), cx)
            {
                cx.stop_propagation();
                return;
            }
        }

        match key {
            "escape" => {
                self.bubble_dismissed = true;
                self.block_menu_index = None;
                cx.notify();
            }
            "z" if cmd && mods.shift => {
                self.apply_edit(apply_redo, cx);
            }
            "z" if cmd => {
                self.apply_edit(apply_undo, cx);
            }
            "y" if cmd => {
                self.apply_edit(apply_redo, cx);
            }
            "b" if cmd => self.toggle_mark(MarkKind::Bold, cx),
            "i" if cmd => self.toggle_mark(MarkKind::Italic, cx),
            "u" if cmd => self.toggle_mark(MarkKind::Underline, cx),
            "e" if cmd => self.toggle_mark(MarkKind::Code, cx),
            "a" if cmd => self.set_selection(Selection::All, window, cx),
            "c" | "x" if cmd => {
                let text = selected_plain_text(&self.state);
                if !text.is_empty() {
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                    if key == "x" {
                        self.apply_edit(|s, h| apply_insert_text(s, h, ""), cx);
                    }
                }
            }
            "v" if cmd => self.paste_from_clipboard(cx),
            "enter" => {
                self.apply_edit(|s, h| apply_enter(s, h, mods.shift, cmd), cx);
            }
            "backspace" => {
                self.apply_edit(|s, h| apply_backspace(s, h, mods.alt), cx);
            }
            "delete" => {
                self.apply_edit(apply_delete_forward, cx);
            }
            "tab" => {
                if !self.apply_edit(|s, h| apply_tab_in_code_block(s, h, mods.shift), cx) {
                    return;
                }
            }
            "left" | "home" if cmd || key == "home" => {
                self.move_line_edge(true, mods.shift, window, cx);
            }
            "right" | "end" if cmd || key == "end" => {
                self.move_line_edge(false, mods.shift, window, cx);
            }
            "left" | "right" => {
                self.move_horizontal(key == "left", mods.alt, mods.shift, window, cx);
            }
            "up" | "down" => {
                self.move_vertical(key == "down", mods.shift, window, cx);
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    fn handle_mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        if self.block_menu_index.take().is_some() {
            cx.notify();
        }
        if matches!(self.inline_input, Some(InlineInput::ImageCaption { .. })) {
            self.inline_input = None;
            cx.notify();
        }

        if self.clicked_below_last_block(event.position)
            && self.apply_edit(apply_append_paragraph_at_end, cx)
        {
            return;
        }

        let Some((row_idx, doc_pos)) = self.hit_test_doc_pos(event.position) else {
            return;
        };

        if (event.modifiers.platform || event.modifiers.control)
            && let Some(row) = self.rows.get(row_idx)
            && let Some(link) = row
                .links
                .iter()
                .find(|l| doc_pos >= l.doc_range.start && doc_pos <= l.doc_range.end)
        {
            cx.open_url(&link.href);
            return;
        }

        self.dragging = true;
        self.slash_dismissed_at = None;

        if let Some(row) = self.rows.get(row_idx) {
            if event.click_count >= 3 {
                self.set_selection(
                    Selection::Text {
                        anchor: row.content_start,
                        head: row.content_end,
                    },
                    window,
                    cx,
                );
                return;
            }
            if event.click_count == 2
                && let Some(word) = word_bounds_at(&row.text, row.byte_for_doc_pos(doc_pos))
            {
                let a = row.doc_pos_for_byte(word.start);
                let b = row.doc_pos_for_byte(word.end);
                self.set_selection(Selection::Text { anchor: a, head: b }, window, cx);
                return;
            }
        }

        let (anchor, _) = self.selection_endpoints();
        self.set_selection(
            selection_or_cursor(anchor, doc_pos, event.modifiers.shift),
            window,
            cx,
        );
    }

    fn build_floating_overlay(
        &self,
        sel_range: &Range<usize>,
        head: usize,
        show_bubble: bool,
        active_marks: &[MarkKind],
        active_slash: Option<(Range<usize>, Vec<SlashBlockOption>)>,
        active_link: Option<LinkSpan>,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        let palette = self.palette;

        if let Some(menu_idx) = self.block_menu_index {
            let grip_target = self.grip_bounds.get()?;
            let block_kind = &self.rows.get(menu_idx)?.kind;
            return Some(overlays::float_anchored(
                format!("block-menu-anim-{menu_idx}"),
                grip_target,
                false,
                overlays::render_block_menu(menu_idx, self.rows.len(), block_kind, palette, cx),
            ));
        }

        if let Some(InlineInput::Link { input, .. }) = &self.inline_input {
            let target = self
                .selection_anchor_bounds(sel_range)
                .or_else(|| self.caret_bounds(head))?;
            return Some(overlays::float_anchored(
                "link-editor-anim",
                target,
                true,
                overlays::render_link_editor(input, palette),
            ));
        }

        if show_bubble {
            let bounds = self.selection_anchor_bounds(sel_range)?;
            return Some(overlays::float_anchored(
                "selection-bubble-anim",
                bounds,
                true,
                overlays::render_selection_bubble(active_marks, palette, cx),
            ));
        }

        if let Some((slash_range, options)) = active_slash {
            let slash_start = slash_range.start;
            let bounds = self.caret_bounds(slash_start)?;
            return Some(overlays::float_anchored(
                format!("slash-menu-anim-{slash_start}"),
                bounds,
                false,
                overlays::render_slash_menu(
                    &options,
                    self.slash_index.min(options.len().saturating_sub(1)),
                    slash_range,
                    palette,
                    cx,
                ),
            ));
        }

        if let Some(link) = active_link {
            let link_start = link.doc_range.start;
            let bounds = self.caret_bounds(link_start)?;
            return Some(overlays::float_anchored(
                format!("link-pill-anim-{link_start}"),
                bounds,
                false,
                overlays::render_active_link_pill(&link.href, link.doc_range, palette, cx),
            ));
        }

        None
    }
}

impl Render for ProseEditor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let palette = self.palette;
        let focused = self.focus.is_focused(window);
        let (anchor, head) = self.selection_endpoints();
        let sel_range = anchor.min(head)..anchor.max(head);
        let caret_pos = (focused && sel_range.is_empty()).then_some(head);
        let is_single_empty_para = self.rows.len() == 1
            && matches!(self.rows[0].kind, BlockKind::Paragraph)
            && self.rows[0].text.is_empty();

        let active_row_idx = self.rows.iter().position(|r| r.contains_doc_pos(head));
        let active_slash = focused.then(|| self.active_slash()).flatten();
        let has_link_editor = matches!(self.inline_input, Some(InlineInput::Link { .. }));
        let show_bubble = focused
            && !self.dragging
            && self.image_resize.is_none()
            && !self.bubble_dismissed
            && !sel_range.is_empty()
            && active_slash.is_none()
            && !has_link_editor
            && self.block_menu_index.is_none();
        let active_marks = if show_bubble {
            active_marks(&self.state)
        } else {
            Vec::new()
        };
        let active_link = (focused
            && sel_range.is_empty()
            && active_slash.is_none()
            && self.block_menu_index.is_none())
            .then(|| self.active_link_at_cursor())
            .flatten();

        let gutter_target_idx = if show_bubble || self.image_resize.is_some() {
            None
        } else {
            self.block_menu_index
                .or(self.gutter.hovered_block)
                .or_else(|| focused.then_some(active_row_idx).flatten())
        };
        let canvas_top = self.canvas_bounds.get().origin.y;
        let gliding_gutter = self
            .gutter
            .sync_target(gutter_target_idx, &self.rows, &self.row_bounds, canvas_top)
            .map(|(idx, label)| {
                view::render_gliding_gutter(
                    GutterRenderProps {
                        row_index: idx,
                        block_label: label,
                        menu_open: self.block_menu_index == Some(idx),
                        from_y: self.gutter.from_y,
                        to_y: self.gutter.to_y,
                        anim_seq: self.gutter.anim_seq,
                        grip_bounds: Rc::clone(&self.grip_bounds),
                        palette,
                    },
                    cx,
                )
            });

        let floating_overlay = self.build_floating_overlay(
            &sel_range,
            head,
            show_bubble,
            &active_marks,
            active_slash,
            active_link,
            cx,
        );

        let entity = cx.entity();
        let focus_handle = self.focus.clone();
        let canvas_bounds_cell = Rc::clone(&self.canvas_bounds);
        let block_ctx = BlockRenderCtx {
            sel_range,
            caret_pos,
            show_empty_placeholder: is_single_empty_para,
            prose_width: self.prose_width(),
            layouts: Rc::clone(&self.layouts),
            row_bounds: Rc::clone(&self.row_bounds),
            active_resize: self.image_resize.as_ref(),
            inline_input: self.inline_input.as_ref(),
            media_resolved: &self.media_resolved,
            media_in_flight: &self.media_in_flight,
            media_failed: &self.media_failed,
            palette,
        };

        let mut content = div()
            .id("prosemirror-canvas")
            .relative()
            .track_focus(&self.focus)
            .cursor_text()
            .w_full()
            .min_h(px(360.))
            .pb(px(140.))
            .flex()
            .flex_col()
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                if !*hovered && this.gutter.hovered_block.is_some() {
                    this.gutter.hovered_block = None;
                    cx.notify();
                }
            }))
            .on_drop(cx.listener(|this, paths: &ExternalPaths, _, cx| {
                this.handle_dropped_files(paths, cx);
            }))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::handle_mouse_down))
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, window, cx| {
                if this.image_resize.is_some() {
                    if event.pressed_button == Some(MouseButton::Left) {
                        this.update_image_resize(event.position.x, cx);
                    } else {
                        this.finish_image_resize(cx);
                    }
                    return;
                }
                if this.dragging
                    && event.pressed_button == Some(MouseButton::Left)
                    && let Some((_, doc_pos)) = this.hit_test_doc_pos(event.position)
                {
                    let (anchor, _) = this.selection_endpoints();
                    this.set_selection(Selection::Text { anchor, head: doc_pos }, window, cx);
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    if this.image_resize.is_some() {
                        this.finish_image_resize(cx);
                    }
                    if this.dragging {
                        this.dragging = false;
                        cx.notify();
                    }
                }),
            )
            .on_key_down(cx.listener(Self::handle_key_down))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, cx| {
                        canvas_bounds_cell.set(bounds);
                        window.handle_input(
                            &focus_handle,
                            ElementInputHandler::new(bounds, entity.clone()),
                            cx,
                        );
                    },
                )
                .absolute()
                .inset_0(),
            );

        for row in &self.rows {
            content = content.child(view::render_block(row, &block_ctx, cx));
        }

        content
            .children(gliding_gutter)
            .children(floating_overlay)
    }
}

impl EntityInputHandler for ProseEditor {
    fn text_for_range(
        &mut self,
        range: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<String> {
        let row = self.active_row()?;
        let start = utf16_to_byte(&row.text, range.start);
        let end = utf16_to_byte(&row.text, range.end).max(start);
        *actual_range = Some(byte_to_utf16(&row.text, start)..byte_to_utf16(&row.text, end));
        Some(row.text[start..end].to_owned())
    }

    fn text_length_utf16(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> Option<usize> {
        let row = self.active_row()?;
        Some(row.content_end.saturating_sub(row.content_start))
    }

    fn selected_text_range(
        &mut self,
        _ignore_disabled_input: bool,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        let (anchor, head) = self.selection_endpoints();
        let row = self.active_row()?;
        let a = anchor
            .clamp(row.content_start, row.content_end)
            .saturating_sub(row.content_start);
        let b = head
            .clamp(row.content_start, row.content_end)
            .saturating_sub(row.content_start);
        Some(UTF16Selection {
            range: a.min(b)..a.max(b),
            reversed: b < a,
        })
    }

    fn set_selected_text_range(
        &mut self,
        range: Range<usize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(row) = self.active_row() else {
            return;
        };
        let a = (row.content_start + range.start).min(row.content_end);
        let b = (row.content_start + range.end).min(row.content_end);
        self.set_selection(Selection::Text { anchor: a, head: b }, window, cx);
    }

    fn marked_text_range(&self, _window: &mut Window, _cx: &mut Context<Self>) -> Option<Range<usize>> {
        None
    }

    fn unmark_text(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {}

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(local) = range
            && let Some(row) = self.active_row()
        {
            let a = (row.content_start + local.start).min(row.content_end);
            let b = (row.content_start + local.end).min(row.content_end);
            self.set_selection(Selection::Text { anchor: a, head: b }, window, cx);
        }
        if apply_insert_text(&mut self.state, &mut self.history, text) {
            self.slash_dismissed_at = None;
            self.block_menu_index = None;
            self.finish_edit(true, cx);
        }
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        new_text: &str,
        _new_selected_range: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.replace_text_in_range(range, new_text, window, cx);
    }

    fn bounds_for_range(
        &mut self,
        _range: Range<usize>,
        element_bounds: Bounds<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let (_, head) = self.selection_endpoints();
        self.caret_bounds(head).or(Some(element_bounds))
    }

    fn selection_bounds_for_range(
        &mut self,
        range: Range<usize>,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Vec<Bounds<Pixels>> {
        self.bounds_for_range(range, bounds, window, cx)
            .into_iter()
            .collect()
    }

    fn character_index_for_point(
        &mut self,
        point: Point<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<usize> {
        let (row_idx, doc_pos) = self.hit_test_doc_pos(point)?;
        let row = self.rows.get(row_idx)?;
        Some(doc_pos.saturating_sub(row.content_start))
    }
}

fn selection_or_cursor(anchor: usize, head: usize, extend: bool) -> Selection {
    if extend {
        Selection::Text { anchor, head }
    } else {
        Selection::cursor(head)
    }
}
