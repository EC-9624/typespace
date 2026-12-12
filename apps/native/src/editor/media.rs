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
use crate::workspace::save_media_bytes;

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
        self.apply_edit(|s, h| apply_set_image_width(s, h, node_pos, width_pct), cx);
    }

    pub fn clear_image_src(&mut self, node_pos: usize, cx: &mut Context<Self>) {
        self.apply_edit(|s, h| apply_set_image_src(s, h, node_pos, ""), cx);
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
            self.set_image_width(resize.node_pos, resize.current_width, cx);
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
        self.open_inline_input(
            "image-url-input",
            "Paste image link and press Enter…",
            String::new(),
            px(12.5),
            window,
            cx,
            |this, _, window, cx| this.submit_image_url_input(window, cx),
            |input, sub| InlineInput::ImageUrl {
                node_pos,
                input,
                _sub: sub,
            },
        );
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
            self.apply_edit(|s, h| apply_set_image_src(s, h, node_pos, &url), cx);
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
        self.open_inline_input(
            "image-caption-input",
            "Add a caption…",
            initial.to_owned(),
            px(12.),
            window,
            cx,
            move |this, text, window, cx| {
                let cap = text.trim().to_owned();
                this.inline_input = None;
                this.apply_edit(|s, h| apply_set_image_caption(s, h, node_pos, &cap), cx);
                window.focus(&this.focus, cx);
            },
            |input, sub| InlineInput::ImageCaption {
                node_pos,
                input,
                _sub: sub,
            },
        );
    }

    fn spawn_media_import<T: Send + 'static>(
        &self,
        cx: &mut Context<Self>,
        work: impl FnOnce(Option<Arc<MediaClient>>, Option<String>) -> Option<T> + Send + 'static,
        apply: impl FnOnce(&mut Self, T, &mut Context<Self>) + 'static,
    ) {
        let media_client = self.media_client.clone();
        let page_id = self.active_page_id.clone();
        let bg = cx.background_executor().clone();
        cx.spawn(async move |this, cx| {
            let result = bg.spawn(async move { work(media_client, page_id) }).await;
            if let Some(value) = result {
                let _ = this.update(cx, |editor, cx| apply(editor, value, cx));
            }
        })
        .detach();
    }

    fn set_image_src_and_caption(
        &mut self,
        node_pos: usize,
        src: &str,
        caption: &str,
        cx: &mut Context<Self>,
    ) {
        self.apply_edit(
            |state, history| {
                let mut changed = apply_set_image_src(state, history, node_pos, src);
                if !caption.is_empty() {
                    changed |= apply_set_image_caption(state, history, node_pos, caption);
                }
                changed
            },
            cx,
        );
    }

    pub fn replace_image_from_drop(
        &mut self,
        node_pos: usize,
        paths: &ExternalPaths,
        cx: &mut Context<Self>,
    ) {
        let candidates: Vec<PathBuf> = paths.paths().to_vec();
        self.spawn_media_import(
            cx,
            move |client, page_id| {
                candidates.into_iter().find_map(|path| {
                    import_or_upload_file(&path, client.as_deref(), page_id.as_deref())
                        .ok()
                        .flatten()
                })
            },
            move |editor, (src, cached_path, caption), cx| {
                if let Some(cache) = cached_path {
                    editor.media_resolved.insert(src.clone(), cache);
                }
                editor.set_image_src_and_caption(node_pos, &src, &caption, cx);
            },
        );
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
                    let bytes = image.bytes().to_vec();
                    self.spawn_media_import(
                        cx,
                        move |client, page_id| {
                            import_or_upload_bytes(&bytes, ext, client.as_deref(), page_id.as_deref())
                                .ok()
                        },
                        |editor, (src, cached_path), cx| {
                            if let Some(cache) = cached_path {
                                editor.media_resolved.insert(src.clone(), cache);
                            }
                            editor.apply_edit(|s, h| apply_insert_image(s, h, &src, "", None), cx);
                        },
                    );
                    return;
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
            self.apply_edit(|s, h| apply_insert_text(s, h, &text), cx);
        }
    }

    pub(super) fn handle_dropped_files(&mut self, paths: &ExternalPaths, cx: &mut Context<Self>) {
        let candidates: Vec<PathBuf> = paths.paths().to_vec();
        self.spawn_media_import(
            cx,
            move |client, page_id| {
                let out: Vec<_> = candidates
                    .into_iter()
                    .filter_map(|path| {
                        import_or_upload_file(&path, client.as_deref(), page_id.as_deref())
                            .ok()
                            .flatten()
                    })
                    .collect();
                (!out.is_empty()).then_some(out)
            },
            |editor, results, cx| {
                for (src, cached_path, _) in &results {
                    if let Some(cache) = cached_path {
                        editor.media_resolved.insert(src.clone(), cache.clone());
                    }
                }
                editor.apply_edit(
                    |state, history| {
                        let mut changed = false;
                        for (src, _, caption) in results {
                            changed |= apply_insert_image(state, history, &src, &caption, None);
                        }
                        changed
                    },
                    cx,
                );
            },
        );
    }

    fn insert_first_image_from_paths(
        &mut self,
        paths: &ExternalPaths,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(path) = paths
            .paths()
            .iter()
            .find(|p| is_supported_image_extension(p).is_some())
            .cloned()
        else {
            return false;
        };
        self.spawn_media_import(
            cx,
            move |client, page_id| {
                import_or_upload_file(&path, client.as_deref(), page_id.as_deref())
                    .ok()
                    .flatten()
            },
            |editor, (src, cached_path, caption), cx| {
                if let Some(cache) = cached_path {
                    editor.media_resolved.insert(src.clone(), cache);
                }
                editor.apply_edit(|s, h| apply_insert_image(s, h, &src, &caption, None), cx);
            },
        );
        true
    }

    fn apply_imported_image(
        &mut self,
        node_pos: usize,
        src: &str,
        caption: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.inline_input = None;
        self.set_image_src_and_caption(node_pos, src, caption, cx);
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
