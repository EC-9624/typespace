use gpui::{Hsla, Pixels, Styled, Svg, svg};

pub use crate::icons_generated::Icon;

/// Render a monochrome SVG icon at `size` tinted with `color`.
pub fn icon(kind: Icon, size: Pixels, color: Hsla) -> Svg {
    svg()
        .data(kind.svg_bytes())
        .size(size)
        .flex_shrink_0()
        .text_color(color)
}

#[cfg(test)]
mod tests {
    use super::Icon;

    #[test]
    fn generated_icons_emit_valid_monochrome_svg() {
        for icon in [Icon::Sidebar, Icon::FolderOpen, Icon::Undo, Icon::More] {
            let markup = std::str::from_utf8(icon.svg_bytes()).expect("valid utf-8 svg");
            assert!(markup.starts_with("<svg "));
            assert!(markup.contains(r#"stroke="black""#));
            assert!(markup.ends_with("</svg>"));
        }

        let more = std::str::from_utf8(Icon::More.svg_bytes()).expect("valid utf-8 svg");
        assert!(more.contains(r#"fill="black""#));
        assert!(!more.contains("currentColor"));
    }
}
