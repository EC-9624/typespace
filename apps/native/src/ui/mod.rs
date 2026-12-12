mod button;
mod floating_pill;
mod icon_button;
mod modal_shell;
mod popover;
mod status_pill;

pub use button::{ButtonVariant, button};
pub use floating_pill::{floating_pill, floating_pill_divider};
pub use icon_button::{IconButtonSurface, icon_button};
pub use modal_shell::modal_shell;
pub use popover::{MenuRowTone, menu_divider, menu_row, menu_section_label, popover_surface};
pub use status_pill::{StatusTone, status_pill};

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::{Path, PathBuf};

    use gpui::{div, px};

    use super::{
        ButtonVariant, IconButtonSurface, MenuRowTone, StatusTone, button, floating_pill,
        floating_pill_divider, icon_button, menu_divider, menu_row, menu_section_label,
        modal_shell, popover_surface, status_pill,
    };
    use crate::icons::Icon;
    use crate::theme::ThemePalette;

    #[test]
    fn all_ui_primitives_build_without_gpui_debug_assert_panics() {
        for palette in [ThemePalette::light(), ThemePalette::dark()] {
            for variant in [
                ButtonVariant::Ghost,
                ButtonVariant::Subtle,
                ButtonVariant::Accent,
                ButtonVariant::Danger,
            ] {
                let _ = button("test-btn", variant, palette);
            }

            for surface in [IconButtonSurface::Ghost, IconButtonSurface::Bubble] {
                let _ = icon_button("test-icon-btn", Icon::Plus, palette)
                    .surface(surface)
                    .active(true)
                    .muted(true)
                    .pill()
                    .hover_bg(palette.subtle)
                    .tooltip("Test")
                    .build();
            }

            let _ = popover_surface("test-popover", palette);
            let _ = menu_section_label("SECTION", palette);
            let _ = menu_divider(palette);
            for tone in [
                MenuRowTone::Default,
                MenuRowTone::Secondary,
                MenuRowTone::Danger,
            ] {
                let _ = menu_row("test-row", "Item", palette)
                    .icon(Icon::File)
                    .tone(tone)
                    .active(true)
                    .checked(true)
                    .shortcut("⌘K")
                    .build();
            }

            let _ = floating_pill(palette);
            let _ = floating_pill_divider(palette);

            for tone in [StatusTone::Muted, StatusTone::Accent, StatusTone::Danger] {
                let _ = status_pill("Saved", Some(Icon::Check), tone, palette);
            }

            let _ = modal_shell(
                "test-backdrop",
                "test-card",
                px(480.),
                palette,
                |_, _, _| {},
                div(),
            );
        }
    }

    fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
        let entries = fs::read_dir(dir).expect("read src dir");
        for entry in entries {
            let path = entry.expect("dir entry").path();
            if path.is_dir() {
                collect_rs_files(&path, out);
            } else if path.extension().and_then(|s| s.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    /// Guard against GPUI's runtime `debug_assert!(hover_style.is_none(), "hover style already set")`:
    /// `icon_button(...).build()`, `button(...)`, and `menu_row(...).build()` already configure `.hover(...)`.
    #[test]
    fn no_call_site_chains_hover_onto_hover_setting_ui_primitives() {
        let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = Vec::new();
        collect_rs_files(&src_dir, &mut files);
        assert!(!files.is_empty());

        for path in files {
            let source = fs::read_to_string(&path).expect("read rust source");
            let prod_source = source.split("#[cfg(test)]").next().unwrap_or(&source);

            for primitive in ["icon_button(", "button(", "menu_row("] {
                let mut offset = 0;
                while let Some(pos) = prod_source[offset..].find(primitive) {
                    let abs_pos = offset + pos;
                    offset = abs_pos + primitive.len();

                    // Skip function definitions (`fn button(`, `pub fn icon_button(`, etc.)
                    let prefix = prod_source[..abs_pos].trim_end();
                    if prefix.ends_with("fn")
                        || prefix.ends_with('_')
                        || prefix
                            .chars()
                            .last()
                            .is_some_and(|c| c.is_ascii_alphanumeric())
                    {
                        continue;
                    }

                    // Walk the method chain on the returned element until balanced `,`, `;`, `)`, or `}`
                    // at nesting depth 0 relative to this call expression.
                    let rest = &prod_source[abs_pos..];
                    let mut depth = 0i32;
                    let mut chain_end = rest.len();
                    for (idx, ch) in rest.char_indices() {
                        match ch {
                            '(' | '[' | '{' => depth += 1,
                            ')' | ']' | '}' => {
                                if depth == 0 {
                                    chain_end = idx;
                                    break;
                                }
                                depth -= 1;
                            }
                            ',' | ';' if depth == 0 => {
                                chain_end = idx;
                                break;
                            }
                            _ => {}
                        }
                    }

                    // Check only top-level method calls (depth == 0) in this chain.
                    let chain = &rest[..chain_end];
                    let mut scan_depth = 0i32;
                    for (idx, ch) in chain.char_indices() {
                        match ch {
                            '(' | '[' | '{' => scan_depth += 1,
                            ')' | ']' | '}' => scan_depth -= 1,
                            '.' if scan_depth == 0 => {
                                assert!(
                                    !chain[idx..].starts_with(".hover("),
                                    "double .hover(...) on {primitive} in {}",
                                    path.display()
                                );
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }
}
