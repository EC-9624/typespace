use std::ops::Range;

use gpui::{prelude::*, *};
use unicode_segmentation::UnicodeSegmentation;

use crate::theme::ThemePalette;

#[derive(Clone, Debug)]
pub enum TextInputEvent {
    Changed(String),
    Submit,
    Escape,
    ArrowUp,
    ArrowDown,
}

/// Native single-line GPUI text input supporting IME, click/drag selection,
/// clipboard copy/cut/paste, and keyboard navigation.
pub struct TextInput {
    id: SharedString,
    placeholder: SharedString,
    text: String,
    anchor: usize,
    head: usize,
    marked: Option<Range<usize>>,
    focus: FocusHandle,
    dragging: bool,
    scroll_x: Pixels,
    layout: Option<(ShapedLine, Bounds<Pixels>)>,
    font_size: Pixels,
    font_weight: FontWeight,
    palette: ThemePalette,
}

impl EventEmitter<TextInputEvent> for TextInput {}

impl Focusable for TextInput {
    fn focus_handle(&self, _cx: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl TextInput {
    pub fn new(
        id: impl Into<SharedString>,
        placeholder: impl Into<SharedString>,
        initial_text: impl Into<String>,
        font_size: Pixels,
        font_weight: FontWeight,
        palette: ThemePalette,
        cx: &mut Context<Self>,
    ) -> Self {
        let text = initial_text.into();
        let len = text.len();
        Self {
            id: id.into(),
            placeholder: placeholder.into(),
            text,
            anchor: len,
            head: len,
            marked: None,
            focus: cx.focus_handle().tab_stop(true),
            dragging: false,
            scroll_x: px(0.),
            layout: None,
            font_size,
            font_weight,
            palette,
        }
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn set_palette(&mut self, palette: ThemePalette, cx: &mut Context<Self>) {
        self.palette = palette;
        cx.notify();
    }

    pub fn set_text(&mut self, text: impl Into<String>, cx: &mut Context<Self>) {
        let next = text.into();
        if self.text == next {
            return;
        }
        let len = next.len();
        self.text = next;
        self.anchor = len;
        self.head = len;
        self.marked = None;
        self.scroll_x = px(0.);
        self.layout = None;
        cx.notify();
    }

    pub fn select_all(&mut self, cx: &mut Context<Self>) {
        self.anchor = 0;
        self.head = self.text.len();
        cx.notify();
    }

    fn selected_range(&self) -> Range<usize> {
        self.anchor.min(self.head)..self.anchor.max(self.head)
    }

    fn utf16_range(&self, bytes: Range<usize>) -> Range<usize> {
        byte_to_utf16(&self.text, bytes.start)..byte_to_utf16(&self.text, bytes.end)
    }

    fn byte_range_from_utf16(&self, units: Range<usize>) -> Range<usize> {
        let a = utf16_to_byte(&self.text, units.start);
        let b = utf16_to_byte(&self.text, units.end);
        a.min(b)..a.max(b)
    }

    fn notify_changed(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.layout = None;
        window.notify_text_input_changed(&self.focus);
        cx.emit(TextInputEvent::Changed(self.text.clone()));
        cx.notify();
    }

    fn move_cursor(&mut self, target: usize, extend: bool, window: &Window, cx: &mut Context<Self>) {
        let clamped = clamp_to_char_boundary(&self.text, target);
        self.head = clamped;
        if !extend {
            self.anchor = clamped;
        }
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn move_horizontal(&mut self, left: bool, word: bool, extend: bool, window: &Window, cx: &mut Context<Self>) {
        if !extend && self.anchor != self.head {
            let edge = if left {
                self.anchor.min(self.head)
            } else {
                self.anchor.max(self.head)
            };
            self.move_cursor(edge, false, window, cx);
            return;
        }
        let next = step_offset(&self.text, self.head, left, word);
        self.move_cursor(next, extend, window, cx);
    }

    fn replace_bytes(&mut self, range: Range<usize>, replacement: &str, window: &Window, cx: &mut Context<Self>) {
        let clean = replacement.replace(['\r', '\n'], " ");
        let start = clamp_to_char_boundary(&self.text, range.start);
        let end = clamp_to_char_boundary(&self.text, range.end).max(start);
        self.text.replace_range(start..end, &clean);
        let next = start + clean.len();
        self.anchor = next;
        self.head = next;
        self.marked = None;
        self.notify_changed(window, cx);
    }

    fn handle_key_down(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.marked.is_some() {
            return;
        }
        let key = event.keystroke.key.as_str();
        let mods = event.keystroke.modifiers;
        let cmd = mods.platform || mods.control;

        match key {
            "enter" => cx.emit(TextInputEvent::Submit),
            "escape" => cx.emit(TextInputEvent::Escape),
            "up" => cx.emit(TextInputEvent::ArrowUp),
            "down" => cx.emit(TextInputEvent::ArrowDown),
            "a" if cmd => {
                self.select_all(cx);
                window.notify_text_selection_changed(&self.focus);
            }
            "c" | "x" if cmd => {
                let range = self.selected_range();
                if !range.is_empty() {
                    cx.write_to_clipboard(ClipboardItem::new_string(
                        self.text[range.clone()].to_owned(),
                    ));
                    if key == "x" {
                        self.replace_bytes(range, "", window, cx);
                    }
                }
            }
            "v" if cmd => {
                if let Some(item) = cx.read_from_clipboard()
                    && let Some(text) = item.text()
                {
                    let range = self.selected_range();
                    self.replace_bytes(range, &text, window, cx);
                }
            }
            "left" | "home" if cmd || key == "home" => {
                self.move_cursor(0, mods.shift, window, cx);
            }
            "right" | "end" if cmd || key == "end" => {
                self.move_cursor(self.text.len(), mods.shift, window, cx);
            }
            "left" | "right" => {
                self.move_horizontal(key == "left", mods.alt, mods.shift, window, cx);
            }
            "backspace" => {
                let range = self.selected_range();
                if !range.is_empty() {
                    self.replace_bytes(range, "", window, cx);
                } else if self.head > 0 {
                    let prev = if cmd {
                        0
                    } else {
                        step_offset(&self.text, self.head, true, mods.alt)
                    };
                    self.replace_bytes(prev..self.head, "", window, cx);
                }
            }
            "delete" => {
                let range = self.selected_range();
                if !range.is_empty() {
                    self.replace_bytes(range, "", window, cx);
                } else if self.head < self.text.len() {
                    let next = step_offset(&self.text, self.head, false, mods.alt);
                    self.replace_bytes(self.head..next, "", window, cx);
                }
            }
            _ => return,
        }
        cx.stop_propagation();
    }

    fn hit_byte(&self, pos: Point<Pixels>) -> Option<usize> {
        let (line, bounds) = self.layout.as_ref()?;
        Some(
            line.closest_index_for_x(pos.x - bounds.left() + self.scroll_x)
                .min(self.text.len()),
        )
    }

    fn handle_mouse_down(&mut self, event: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        let Some(byte) = self.hit_byte(event.position) else {
            return;
        };
        self.dragging = true;
        if event.click_count >= 3 {
            self.anchor = 0;
            self.head = self.text.len();
        } else if event.click_count == 2
            && let Some(word) = word_bounds_at(&self.text, byte)
        {
            self.anchor = word.start;
            self.head = word.end;
        } else {
            self.head = byte;
            if !event.modifiers.shift {
                self.anchor = byte;
            }
        }
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn paint_field(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        let is_placeholder = self.text.is_empty() && !self.placeholder.is_empty();
        let display: SharedString = if is_placeholder {
            self.placeholder.clone()
        } else {
            self.text.clone().into()
        };

        let mut text_style = window.text_style();
        text_style.font_family = self.palette.ui_font().into();
        text_style.font_weight = self.font_weight;
        text_style.font_size = self.font_size.into();

        let mut run = text_style.to_run(display.len());
        run.color = if is_placeholder {
            self.palette.ink_muted
        } else {
            self.palette.ink
        };

        let line = window
            .text_system()
            .shape_line(display, self.font_size, &[run], None);

        let caret_x = if is_placeholder {
            px(0.)
        } else {
            line.x_for_index(self.head)
        };
        let visible_w = (bounds.size.width - px(2.)).max(px(0.));
        self.scroll_x = self
            .scroll_x
            .min((line.width - visible_w).max(px(0.)))
            .min(caret_x)
            .max(caret_x - visible_w);

        let origin = bounds.origin - point(self.scroll_x, px(0.));

        window.handle_input(
            &self.focus,
            ElementInputHandler::new(bounds, cx.entity()),
            cx,
        );

        let selection = self.selected_range();
        let focused = self.focus.is_focused(window);
        let palette = self.palette;

        window.with_content_mask(Some(ContentMask { bounds }), |window| {
            if !is_placeholder && !selection.is_empty() {
                let x0 = line.x_for_index(selection.start);
                let x1 = line.x_for_index(selection.end);
                window.paint_quad(fill(
                    Bounds::new(
                        origin + point(x0.min(x1), px(1.)),
                        size((x0.max(x1) - x0.min(x1)).max(px(2.)), bounds.size.height - px(2.)),
                    ),
                    palette.selection,
                ));
            }

            let _ = line.paint(origin, bounds.size.height, TextAlign::Left, None, window, cx);

            if let Some(marked) = &self.marked
                && !is_placeholder
            {
                let x0 = line.x_for_index(marked.start.min(self.text.len()));
                let x1 = line.x_for_index(marked.end.min(self.text.len()));
                window.paint_quad(fill(
                    Bounds::new(
                        origin + point(x0, bounds.size.height - px(2.)),
                        size((x1 - x0).max(px(1.)), px(1.5)),
                    ),
                    palette.accent,
                ));
            }

            if focused && selection.is_empty() {
                let cx_pos = if is_placeholder {
                    px(0.)
                } else {
                    line.x_for_index(self.head)
                };
                window.paint_quad(fill(
                    Bounds::new(
                        origin + point(cx_pos, px(2.)),
                        size(px(2.), (bounds.size.height - px(4.)).max(px(14.))),
                    ),
                    palette.accent,
                ));
            }
        });

        self.layout = Some((line, bounds));
    }
}

impl Render for TextInput {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        div()
            .id(self.id.clone())
            .track_focus(&self.focus)
            .role(Role::TextInput)
            .cursor_text()
            .w_full()
            .h(self.font_size * 1.35)
            .on_mouse_down(MouseButton::Left, cx.listener(Self::handle_mouse_down))
            .on_mouse_move(cx.listener(|this, event: &MouseMoveEvent, window, cx| {
                if this.dragging
                    && event.pressed_button == Some(MouseButton::Left)
                    && let Some(byte) = this.hit_byte(event.position)
                {
                    this.move_cursor(byte, true, window, cx);
                }
            }))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| {
                    this.dragging = false;
                }),
            )
            .on_key_down(cx.listener(Self::handle_key_down))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, _, window, cx| {
                        entity.update(cx, |input, cx| input.paint_field(bounds, window, cx));
                    },
                )
                .w_full()
                .h_full(),
            )
    }
}

impl EntityInputHandler for TextInput {
    fn text_for_range(
        &mut self,
        range: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<String> {
        let bytes = self.byte_range_from_utf16(range);
        *actual_range = Some(self.utf16_range(bytes.clone()));
        Some(self.text[bytes].to_owned())
    }

    fn text_length_utf16(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> Option<usize> {
        Some(self.text.encode_utf16().count())
    }

    fn selected_text_range(
        &mut self,
        _ignore_disabled_input: bool,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.utf16_range(self.selected_range()),
            reversed: self.head < self.anchor,
        })
    }

    fn set_selected_text_range(
        &mut self,
        range: Range<usize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let bytes = self.byte_range_from_utf16(range);
        self.anchor = bytes.start;
        self.head = bytes.end;
        window.notify_text_selection_changed(&self.focus);
        cx.notify();
    }

    fn marked_text_range(&self, _window: &mut Window, _cx: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.clone().map(|r| self.utf16_range(r))
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        self.notify_changed(window, cx);
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = range
            .map(|r| self.byte_range_from_utf16(r))
            .or_else(|| self.marked.take())
            .unwrap_or_else(|| self.selected_range());
        self.replace_bytes(target, text, window, cx);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        new_text: &str,
        new_selected_range: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let target = range
            .map(|r| self.byte_range_from_utf16(r))
            .or_else(|| self.marked.clone())
            .unwrap_or_else(|| self.selected_range());
        let start = clamp_to_char_boundary(&self.text, target.start);
        let end = clamp_to_char_boundary(&self.text, target.end).max(start);
        let clean = new_text.replace(['\r', '\n'], " ");
        self.text.replace_range(start..end, &clean);
        let mark_end = start + clean.len();
        self.marked = (!clean.is_empty()).then_some(start..mark_end);
        if let Some(rel) = new_selected_range {
            self.anchor = start + utf16_to_byte(&clean, rel.start);
            self.head = start + utf16_to_byte(&clean, rel.end);
        } else {
            self.anchor = mark_end;
            self.head = mark_end;
        }
        self.notify_changed(window, cx);
    }

    fn bounds_for_range(
        &mut self,
        range: Range<usize>,
        _bounds: Bounds<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let (line, bounds) = self.layout.as_ref()?;
        let bytes = self.byte_range_from_utf16(range);
        let x0 = (bounds.left() + line.x_for_index(bytes.start) - self.scroll_x)
            .clamp(bounds.left(), bounds.right());
        let x1 = (bounds.left() + line.x_for_index(bytes.end) - self.scroll_x)
            .clamp(bounds.left(), bounds.right());
        Some(Bounds::new(
            point(x0.min(x1), bounds.top()),
            size((x0.max(x1) - x0.min(x1)).max(px(1.)), bounds.size.height),
        ))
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
        let (_, bounds) = self.layout.as_ref()?;
        if !bounds.contains(&point) {
            return None;
        }
        Some(byte_to_utf16(&self.text, self.hit_byte(point)?))
    }
}

/// Step one grapheme or word boundary left or right from `byte` in `text`.
pub fn step_offset(text: &str, byte: usize, left: bool, word: bool) -> usize {
    let clamped = clamp_to_char_boundary(text, byte);
    match (left, word) {
        (true, true) => text[..clamped]
            .unicode_word_indices()
            .next_back()
            .map_or(0, |(idx, _)| idx),
        (false, true) => text[clamped..]
            .unicode_word_indices()
            .next()
            .map_or(text.len(), |(idx, w)| clamped + idx + w.len()),
        (true, false) => text[..clamped]
            .grapheme_indices(true)
            .next_back()
            .map_or(0, |(idx, _)| idx),
        (false, false) => {
            clamped
                + text[clamped..]
                    .graphemes(true)
                    .next()
                    .map_or(0, str::len)
        }
    }
}

/// Find the byte range of the word containing `byte` (for double-click selection).
pub fn word_bounds_at(text: &str, byte: usize) -> Option<Range<usize>> {
    let clamped = clamp_to_char_boundary(text, byte);
    text.split_word_bound_indices()
        .find(|(idx, s)| clamped < idx + s.len())
        .map(|(idx, s)| idx..idx + s.len())
}

pub fn utf16_to_byte(text: &str, utf16_offset: usize) -> usize {
    let mut units = 0usize;
    for (byte_idx, ch) in text.char_indices() {
        if units >= utf16_offset {
            return byte_idx;
        }
        units += ch.len_utf16();
    }
    text.len()
}

pub fn byte_to_utf16(text: &str, byte_offset: usize) -> usize {
    let clamped = clamp_to_char_boundary(text, byte_offset);
    text[..clamped].encode_utf16().count()
}

pub fn clamp_to_char_boundary(text: &str, mut offset: usize) -> usize {
    offset = offset.min(text.len());
    while offset > 0 && !text.is_char_boundary(offset) {
        offset -= 1;
    }
    offset
}
