use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use gpui::{prelude::*, *};

use crate::editor::blocks::BlockKind;
use crate::editor::commands::{
    apply_insert_image, apply_insert_text, apply_set_image_caption, apply_set_image_src,
    apply_set_image_width,
};
use crate::editor::{InlineInput, ProseEditor};
use crate::sync::media::{MediaClient, is_supported_image_extension};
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

    pub(super) fn ensure_media_cached_for_rows(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.media_client.clone() else {
            return;
        };
        let srcs: Vec<String> = self
            .rows
            .iter()
            .filter_map(|row| match &row.kind {
                BlockKind::ImageBlock { src, .. } if !src.is_empty() => Some(src.to_string()),
                _ => None,
            })
            .collect();

        for src in srcs {
            if Path::new(&src).is_file() {
                continue;
            }
            if let Some(cached) = self.media_resolved.get(&src)
                && cached.is_file()
            {
                continue;
            }
            if let Some(disk_cached) = client.cached_local_path(&src) {
                self.media_resolved.insert(src, disk_cached);
                continue;
            }
            if !client.is_remote() && !src.starts_with("/media/") {
                continue;
            }
            if client.resolve_media_url(&src).is_none()
                || self.media_in_flight.contains(&src)
                || self.media_failed.contains(&src)
            {
                continue;
            }

            self.media_in_flight.insert(src.clone());
            let bg = cx.background_executor().clone();
            let client_clone = Arc::clone(&client);
            cx.spawn(async move |this, cx| {
                let src_for_bg = src.clone();
                let fetched = bg
                    .spawn(async move { client_clone.fetch_and_cache(&src_for_bg) })
                    .await;
                let _ = this.update(cx, |editor, cx| {
                    editor.media_in_flight.remove(&src);
                    match fetched {
                        Ok(path) => {
                            editor.media_failed.remove(&src);
                            editor.media_resolved.insert(src, path);
                        }
                        Err(_) => {
                            editor.media_failed.insert(src);
                        }
                    }
                    cx.notify();
                });
            })
            .detach();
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
        let media_client = self.media_client.clone();
        let page_id = self.active_page_id.clone();
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = prompt.await else {
                return;
            };
            let Some(path) = paths.into_iter().next() else {
                return;
            };
            let bg = cx.background_executor().clone();
            let imported = bg
                .spawn(async move { import_or_upload_file(&path, media_client.as_deref(), page_id.as_deref()) })
                .await;
            if let Ok(Some((src, cached_path, caption))) = imported {
                let _ = this.update_in(cx, |editor, window, cx| {
                    if let Some(cache) = cached_path {
                        editor.media_resolved.insert(src.clone(), cache);
                    }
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
        if let Some(client) = self.media_client.clone().filter(|c| c.is_remote()) {
            let candidates: Vec<PathBuf> = paths.paths().to_vec();
            let page_id = self.active_page_id.clone();
            let bg = cx.background_executor().clone();
            cx.spawn(async move |this, cx| {
                let uploaded = bg
                    .spawn(async move {
                        for path in candidates {
                            if let Ok(Some(res)) =
                                import_or_upload_file(&path, Some(&client), page_id.as_deref())
                            {
                                return Some(res);
                            }
                        }
                        None
                    })
                    .await;
                if let Some((src, cached_path, caption)) = uploaded {
                    let _ = this.update(cx, |editor, cx| {
                        if let Some(cache) = cached_path {
                            editor.media_resolved.insert(src.clone(), cache);
                        }
                        let mut changed =
                            apply_set_image_src(&mut editor.state, &mut editor.history, node_pos, &src);
                        if !caption.is_empty() {
                            changed |= apply_set_image_caption(
                                &mut editor.state,
                                &mut editor.history,
                                node_pos,
                                &caption,
                            );
                        }
                        editor.finish_edit(changed, cx);
                    });
                }
            })
            .detach();
            return;
        }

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
                    if let Some(client) = self.media_client.clone().filter(|c| c.is_remote()) {
                        let bytes = image.bytes().to_vec();
                        let ext_owned = ext.to_owned();
                        let page_id = self.active_page_id.clone();
                        let bg = cx.background_executor().clone();
                        cx.spawn(async move |this, cx| {
                            let uploaded = bg
                                .spawn(async move {
                                    import_or_upload_bytes(
                                        &bytes,
                                        &ext_owned,
                                        Some(&client),
                                        page_id.as_deref(),
                                    )
                                })
                                .await;
                            if let Ok((src, cached_path)) = uploaded {
                                let _ = this.update(cx, |editor, cx| {
                                    if let Some(cache) = cached_path {
                                        editor.media_resolved.insert(src.clone(), cache);
                                    }
                                    let changed = apply_insert_image(
                                        &mut editor.state,
                                        &mut editor.history,
                                        &src,
                                        "",
                                        None,
                                    );
                                    editor.finish_edit(changed, cx);
                                });
                            }
                        })
                        .detach();
                        return;
                    }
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
        if let Some(client) = self.media_client.clone().filter(|c| c.is_remote()) {
            let candidates: Vec<PathBuf> = paths.paths().to_vec();
            let page_id = self.active_page_id.clone();
            let bg = cx.background_executor().clone();
            cx.spawn(async move |this, cx| {
                let results = bg
                    .spawn(async move {
                        let mut out = Vec::new();
                        for path in candidates {
                            if let Ok(Some(res)) =
                                import_or_upload_file(&path, Some(&client), page_id.as_deref())
                            {
                                out.push(res);
                            }
                        }
                        out
                    })
                    .await;
                if !results.is_empty() {
                    let _ = this.update(cx, |editor, cx| {
                        let mut changed = false;
                        for (src, cached_path, caption) in results {
                            if let Some(cache) = cached_path {
                                editor.media_resolved.insert(src.clone(), cache);
                            }
                            changed |= apply_insert_image(
                                &mut editor.state,
                                &mut editor.history,
                                &src,
                                &caption,
                                None,
                            );
                        }
                        editor.finish_edit(changed, cx);
                    });
                }
            })
            .detach();
            return;
        }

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
        if let Some(client) = self.media_client.clone().filter(|c| c.is_remote()) {
            let first_image = paths
                .paths()
                .iter()
                .find(|p| is_supported_image_extension(p).is_some())
                .cloned();
            let Some(path) = first_image else {
                return false;
            };
            let page_id = self.active_page_id.clone();
            let bg = cx.background_executor().clone();
            cx.spawn(async move |this, cx| {
                let uploaded = bg
                    .spawn(async move {
                        import_or_upload_file(&path, Some(&client), page_id.as_deref())
                    })
                    .await;
                if let Ok(Some((src, cached_path, caption))) = uploaded {
                    let _ = this.update(cx, |editor, cx| {
                        if let Some(cache) = cached_path {
                            editor.media_resolved.insert(src.clone(), cache);
                        }
                        let changed = apply_insert_image(
                            &mut editor.state,
                            &mut editor.history,
                            &src,
                            &caption,
                            None,
                        );
                        editor.finish_edit(changed, cx);
                    });
                }
            })
            .detach();
            return true;
        }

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

fn import_or_upload_bytes(
    bytes: &[u8],
    ext: &str,
    media_client: Option<&MediaClient>,
    page_id: Option<&str>,
) -> Result<(String, Option<PathBuf>), std::io::Error> {
    if let Some(client) = media_client
        && client.is_remote()
        && let Ok((public_url, cached_path)) = client.upload_image(bytes, ext, page_id)
    {
        return Ok((public_url, Some(cached_path)));
    }
    let saved = save_media_bytes(bytes, ext)?;
    let src = saved.to_string_lossy().into_owned();
    Ok((src, Some(saved)))
}

fn import_or_upload_file(
    source: &Path,
    media_client: Option<&MediaClient>,
    page_id: Option<&str>,
) -> Result<Option<(String, Option<PathBuf>, String)>, std::io::Error> {
    let Some(ext) = is_supported_image_extension(source) else {
        return Ok(None);
    };
    let bytes = fs::read(source)?;
    let (src, cached) = import_or_upload_bytes(&bytes, &ext, media_client, page_id)?;
    let caption = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned();
    Ok(Some((src, cached, caption)))
}
