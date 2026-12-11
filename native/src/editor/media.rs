use gpui::{prelude::*, *};

use crate::editor::commands::{
    apply_insert_image, apply_insert_text, apply_set_image_caption, apply_set_image_src,
    apply_set_image_width,
};
use crate::editor::{InlineInput, ProseEditor};
use crate::text_input::{TextInput, TextInputEvent};
use crate::workspace::{import_media_file, save_media_bytes};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ResizeSide {
    Left,
    Right,
}

#[derive(Clone, Debug)]
pub(super) struct ImageResizeState {
    pub node_pos: usize,
    pub side: ResizeSide,
    pub start_x: Pixels,
    pub start_width: u8,
    pub current_width: u8,
    pub container_width: Pixels,
}

impl ProseEditor {
    pub fn set_image_width(&mut self, node_pos: usize, width_pct: u8, cx: &mut Context<Self>) {
        let changed = apply_set_image_width(&mut self.state, &mut self.history, node_pos, width_pct);
        self.finish_edit(changed, cx);
    }

    pub fn clear_image_src(&mut self, node_pos: usize, cx: &mut Context<Self>) {
        let changed = apply_set_image_src(&mut self.state, &mut self.history, node_pos, "");
        self.finish_edit(changed, cx);
    }

    pub(super) fn start_image_resize(
        &mut self,
        node_pos: usize,
        side: ResizeSide,
        start_x: Pixels,
        start_width: u8,
        cx: &mut Context<Self>,
    ) {
        self.image_resize = Some(ImageResizeState {
            node_pos,
            side,
            start_x,
            start_width,
            current_width: start_width,
            container_width: self.prose_width(),
        });
        cx.notify();
    }

    pub(super) fn update_image_resize(&mut self, mouse_x: Pixels, cx: &mut Context<Self>) {
        let Some(resize) = &mut self.image_resize else {
            return;
        };
        let dx = f32::from(mouse_x - resize.start_x);
        let signed = match resize.side {
            ResizeSide::Right => dx,
            ResizeSide::Left => -dx,
        };
        let container = f32::from(resize.container_width).max(320.0);
        let delta_pct = ((signed * 2.0) / container) * 100.0;
        let next = (f32::from(resize.start_width) + delta_pct)
            .round()
            .clamp(42.0, 100.0) as u8;
        if next != resize.current_width {
            resize.current_width = next;
            cx.notify();
        }
    }

    pub(super) fn finish_image_resize(&mut self, cx: &mut Context<Self>) {
        let Some(resize) = self.image_resize.take() else {
            return;
        };
        if resize.current_width != resize.start_width {
            let changed = apply_set_image_width(
                &mut self.state,
                &mut self.history,
                resize.node_pos,
                resize.current_width,
            );
            self.finish_edit(changed, cx);
        } else {
            cx.notify();
        }
    }

    pub fn open_image_picker_for_block(
        &mut self,
        node_pos: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let prompt = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("Choose an image".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = prompt.await else {
                return;
            };
            let Some(path) = paths.into_iter().next() else {
                return;
            };
            let bg = cx.background_executor().clone();
            let imported = bg.spawn(async move { import_media_file(&path) }).await;
            if let Ok(Some((saved_path, caption))) = imported {
                let src = saved_path.to_string_lossy().into_owned();
                let _ = this.update_in(cx, |editor, window, cx| {
                    editor.apply_imported_image(node_pos, &src, &caption, window, cx);
                });
            }
        })
        .detach();
    }

    pub fn open_image_url_input(
        &mut self,
        node_pos: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let palette = self.palette;
        let input = cx.new(|cx| {
            TextInput::new(
                "image-url-input",
                "Paste image link and press Enter…",
                String::new(),
                px(12.5),
                FontWeight::NORMAL,
                palette,
                cx,
            )
        });
        let sub = cx.subscribe_in(&input, window, |this, _, event, window, cx| match event {
            TextInputEvent::Submit => this.submit_image_url_input(window, cx),
            TextInputEvent::Escape => this.cancel_inline_input(window, cx),
            _ => {}
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.inline_input = Some(InlineInput::ImageUrl {
            node_pos,
            input,
            _sub: sub,
        });
        cx.notify();
    }

    pub fn submit_image_url_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(InlineInput::ImageUrl {
            node_pos, input, ..
        }) = self.inline_input.take()
        else {
            return;
        };
        let url = input.read(cx).text().trim().to_owned();
        if url.starts_with("http://") || url.starts_with("https://") || url.starts_with('/') {
            let changed = apply_set_image_src(&mut self.state, &mut self.history, node_pos, &url);
            self.finish_edit(changed, cx);
        } else {
            cx.notify();
        }
        window.focus(&self.focus, cx);
    }

    pub fn open_image_caption_input(
        &mut self,
        node_pos: usize,
        initial: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let palette = self.palette;
        let input = cx.new(|cx| {
            TextInput::new(
                "image-caption-input",
                "Add a caption…",
                initial.to_owned(),
                px(12.),
                FontWeight::NORMAL,
                palette,
                cx,
            )
        });
        let sub = cx.subscribe_in(&input, window, move |this, input, event, window, cx| {
            match event {
                TextInputEvent::Submit => {
                    let cap = input.read(cx).text().trim().to_owned();
                    this.inline_input = None;
                    let changed =
                        apply_set_image_caption(&mut this.state, &mut this.history, node_pos, &cap);
                    this.finish_edit(changed, cx);
                    window.focus(&this.focus, cx);
                }
                TextInputEvent::Escape => this.cancel_inline_input(window, cx),
                _ => {}
            }
        });
        let handle = input.read(cx).focus_handle(cx);
        window.focus(&handle, cx);
        self.inline_input = Some(InlineInput::ImageCaption {
            node_pos,
            input,
            _sub: sub,
        });
        cx.notify();
    }

    pub fn replace_image_from_drop(
        &mut self,
        node_pos: usize,
        paths: &ExternalPaths,
        cx: &mut Context<Self>,
    ) {
        for path in paths.paths() {
            if let Ok(Some((saved, caption))) = import_media_file(path) {
                let src = saved.to_string_lossy().into_owned();
                let mut changed =
                    apply_set_image_src(&mut self.state, &mut self.history, node_pos, &src);
                if !caption.is_empty() {
                    changed |= apply_set_image_caption(
                        &mut self.state,
                        &mut self.history,
                        node_pos,
                        &caption,
                    );
                }
                self.finish_edit(changed, cx);
                return;
            }
        }
    }

    pub(super) fn paste_from_clipboard(&mut self, cx: &mut Context<Self>) {
        let Some(item) = cx.read_from_clipboard() else {
            return;
        };
        for entry in item.entries() {
            match entry {
                ClipboardEntry::Image(image) => {
                    let ext = match image.format() {
                        ImageFormat::Jpeg => "jpg",
                        ImageFormat::Webp => "webp",
                        ImageFormat::Gif => "gif",
                        _ => "png",
                    };
                    if let Ok(path) = save_media_bytes(image.bytes(), ext) {
                        let src = path.to_string_lossy().into_owned();
                        let changed =
                            apply_insert_image(&mut self.state, &mut self.history, &src, "", None);
                        self.finish_edit(changed, cx);
                        return;
                    }
                }
                ClipboardEntry::ExternalPaths(paths) => {
                    if self.insert_first_image_from_paths(paths, cx) {
                        return;
                    }
                }
                _ => {}
            }
        }
        if let Some(text) = item.text() {
            let changed = apply_insert_text(&mut self.state, &mut self.history, &text);
            self.finish_edit(changed, cx);
        }
    }

    pub(super) fn handle_dropped_files(&mut self, paths: &ExternalPaths, cx: &mut Context<Self>) {
        for path in paths.paths() {
            if let Ok(Some((saved, caption))) = import_media_file(path) {
                let src = saved.to_string_lossy().into_owned();
                let changed =
                    apply_insert_image(&mut self.state, &mut self.history, &src, &caption, None);
                self.finish_edit(changed, cx);
            }
        }
    }

    fn insert_first_image_from_paths(
        &mut self,
        paths: &ExternalPaths,
        cx: &mut Context<Self>,
    ) -> bool {
        for path in paths.paths() {
            if let Ok(Some((saved, caption))) = import_media_file(path) {
                let src = saved.to_string_lossy().into_owned();
                let changed =
                    apply_insert_image(&mut self.state, &mut self.history, &src, &caption, None);
                self.finish_edit(changed, cx);
                return true;
            }
        }
        false
    }

    fn apply_imported_image(
        &mut self,
        node_pos: usize,
        src: &str,
        caption: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let mut changed = apply_set_image_src(&mut self.state, &mut self.history, node_pos, src);
        if !caption.is_empty() {
            changed |=
                apply_set_image_caption(&mut self.state, &mut self.history, node_pos, caption);
        }
        self.inline_input = None;
        self.finish_edit(changed, cx);
        window.focus(&self.focus, cx);
    }
}
