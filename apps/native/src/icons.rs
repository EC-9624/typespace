use gpui::{Hsla, Pixels, Styled, Svg, svg};

/// Crisp monochrome Lucide SVG icons mirroring `packages/shared/src/icons/icon-paths.ts`.
///
/// Rendered directly on the GPU via GPUI's monochrome SVG atlas (`svg().data(...)`)
/// and tinted with `.text_color(...)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Icon {
    Sidebar,
    ChevronRight,
    ChevronDown,
    More,
    Grip,
    Folder,
    FolderPlus,
    File,
    Search,
    Plus,
    Close,
    Check,
    ArrowUp,
    ArrowDown,
    Sun,
    Moon,
    Edit,
    Copy,
    Duplicate,
    Trash,
    Link,
    Unlink,
    ExternalLink,
    Paragraph,
    Heading1,
    Heading2,
    Checklist,
    Callout,
    Blockquote,
    Code,
    Divider,
    Image,
}

macro_rules! lucide_svg {
    ($body:literal) => {
        concat!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">"#,
            $body,
            "</svg>"
        )
        .as_bytes()
    };
}

impl Icon {
    pub const fn svg_bytes(self) -> &'static [u8] {
        match self {
            Self::Sidebar => lucide_svg!(r#"<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>"#),
            Self::ChevronRight => lucide_svg!(r#"<path d="m9 18 6-6-6-6"/>"#),
            Self::ChevronDown => lucide_svg!(r#"<path d="m6 9 6 6 6-6"/>"#),
            Self::More => lucide_svg!(r#"<circle cx="12" cy="12" r="1" fill="black"/><circle cx="19" cy="12" r="1" fill="black"/><circle cx="5" cy="12" r="1" fill="black"/>"#),
            Self::Grip => lucide_svg!(r#"<circle cx="9" cy="6" r="1" fill="black"/><circle cx="15" cy="6" r="1" fill="black"/><circle cx="9" cy="12" r="1" fill="black"/><circle cx="15" cy="12" r="1" fill="black"/><circle cx="9" cy="18" r="1" fill="black"/><circle cx="15" cy="18" r="1" fill="black"/>"#),
            Self::Folder => lucide_svg!(r#"<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>"#),
            Self::FolderPlus => lucide_svg!(r#"<path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>"#),
            Self::File => lucide_svg!(r#"<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 13h4"/><path d="M10 17h4"/>"#),
            Self::Search => lucide_svg!(r#"<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>"#),
            Self::Plus => lucide_svg!(r#"<path d="M12 5v14"/><path d="M5 12h14"/>"#),
            Self::Close => lucide_svg!(r#"<path d="M18 6 6 18"/><path d="m6 6 12 12"/>"#),
            Self::Check => lucide_svg!(r#"<path d="M20 6 9 17l-5-5"/>"#),
            Self::ArrowUp => lucide_svg!(r#"<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>"#),
            Self::ArrowDown => lucide_svg!(r#"<line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>"#),
            Self::Sun => lucide_svg!(r#"<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>"#),
            Self::Moon => lucide_svg!(r#"<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>"#),
            Self::Edit => lucide_svg!(r#"<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>"#),
            Self::Copy => lucide_svg!(r#"<rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>"#),
            Self::Duplicate => lucide_svg!(r#"<rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>"#),
            Self::Trash => lucide_svg!(r#"<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>"#),
            Self::Link => lucide_svg!(r#"<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>"#),
            Self::Unlink => lucide_svg!(r#"<path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71"/><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71"/><line x1="8" y1="2" x2="8" y2="5"/><line x1="2" y1="8" x2="5" y2="8"/><line x1="16" y1="19" x2="16" y2="22"/><line x1="19" y1="16" x2="22" y2="16"/>"#),
            Self::ExternalLink => lucide_svg!(r#"<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>"#),
            Self::Paragraph => lucide_svg!(r#"<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="18" y2="12"/><line x1="4" y1="18" x2="14" y2="18"/>"#),
            Self::Heading1 => lucide_svg!(r#"<path d="M4 6v12"/><path d="M12 6v12"/><path d="M4 12h8"/><path d="M17 10l2-2v10"/>"#),
            Self::Heading2 => lucide_svg!(r#"<path d="M4 6v12"/><path d="M11 6v12"/><path d="M4 12h7"/><path d="M15 10a2.5 2.5 0 0 1 5 0c0 2-5 4-5 8h5"/>"#),
            Self::Checklist => lucide_svg!(r#"<rect x="3" y="5" width="6" height="6" rx="1.5"/><polyline points="4.5 8 5.5 9 7.5 6.8"/><line x1="12" y1="8" x2="21" y2="8"/><rect x="3" y="14" width="6" height="6" rx="1.5"/><line x1="12" y1="17" x2="21" y2="17"/>"#),
            Self::Callout => lucide_svg!(r#"<rect x="3" y="4" width="18" height="16" rx="3"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="8" r="0.75"/>"#),
            Self::Blockquote => lucide_svg!(r#"<path d="M6 5v14"/><line x1="11" y1="8" x2="20" y2="8"/><line x1="11" y1="13" x2="18" y2="13"/><line x1="11" y1="18" x2="16" y2="18"/>"#),
            Self::Code => lucide_svg!(r#"<polyline points="8 8 4 12 8 16"/><polyline points="16 8 20 12 16 16"/><line x1="13.5" y1="6" x2="10.5" y2="18"/>"#),
            Self::Divider => lucide_svg!(r#"<line x1="3" y1="12" x2="21" y2="12"/>"#),
            Self::Image => lucide_svg!(r#"<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9" r="1.5"/><polyline points="21 15 16 10 5 20"/>"#),
        }
    }
}

/// Render a monochrome SVG icon at `size` tinted with `color`.
pub fn icon(kind: Icon, size: Pixels, color: Hsla) -> Svg {
    svg()
        .data(kind.svg_bytes())
        .size(size)
        .flex_shrink_0()
        .text_color(color)
}
