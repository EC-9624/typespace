pub mod button;
pub mod floating_pill;
pub mod icon_button;
pub mod icons;
mod icons_generated;
pub mod modal_shell;
pub mod popover;
pub mod status_pill;
pub mod text_input;
pub mod theme;
pub mod theme_tokens;

pub(crate) type ClickHandler = Box<dyn Fn(&gpui::ClickEvent, &mut gpui::Window, &mut gpui::App) + 'static>;

pub use button::{Button, ButtonColors, ButtonVariant, button, button_colors};
pub use floating_pill::{FloatingPill, FloatingPillDivider, floating_pill, floating_pill_divider};
pub use icon_button::{
    IconButton, IconButtonColors, IconButtonSurface, icon_button, icon_button_colors,
};
pub use icons::{Icon, icon};
pub use modal_shell::{ModalShell, modal_shell};
pub use popover::{
    MenuDivider, MenuRow, MenuRowColors, MenuRowTone, MenuSectionLabel, Popover, menu_divider,
    menu_row, menu_row_colors, menu_section_label, popover,
};
pub use status_pill::{StatusPill, StatusTone, status_pill, status_tone_color};
pub use text_input::{
    TextInput, TextInputEvent, byte_to_utf16, clamp_to_char_boundary, step_offset, utf16_to_byte,
    word_bounds_at,
};
pub use theme::{ThemeMode, ThemePalette};

#[cfg(test)]
mod tests {
    use gpui::{IntoElement, ParentElement, RenderOnce, div, px};

    use super::{
        Button, ButtonVariant, FloatingPill, FloatingPillDivider, Icon, IconButton,
        IconButtonSurface, MenuDivider, MenuRow, MenuRowTone, MenuSectionLabel, ModalShell,
        Popover, StatusPill, StatusTone, ThemePalette, button, floating_pill,
        floating_pill_divider, icon_button, menu_divider, menu_row, menu_section_label,
        modal_shell, popover, status_pill,
    };

    fn assert_encapsulated_component<T: RenderOnce + IntoElement>() {}

    #[test]
    fn all_ui_components_implement_render_once_and_into_element() {
        assert_encapsulated_component::<IconButton>();
        assert_encapsulated_component::<Button>();
        assert_encapsulated_component::<MenuRow>();
        assert_encapsulated_component::<MenuSectionLabel>();
        assert_encapsulated_component::<MenuDivider>();
        assert_encapsulated_component::<Popover>();
        assert_encapsulated_component::<FloatingPill>();
        assert_encapsulated_component::<FloatingPillDivider>();
        assert_encapsulated_component::<StatusPill>();
        assert_encapsulated_component::<ModalShell>();
    }

    #[test]
    fn all_ui_primitives_construct_cleanly_for_both_themes() {
        for palette in [ThemePalette::light(), ThemePalette::dark()] {
            for variant in [
                ButtonVariant::Ghost,
                ButtonVariant::Subtle,
                ButtonVariant::Accent,
                ButtonVariant::Danger,
                ButtonVariant::Bubble,
            ] {
                let _ = button("test-btn", variant, palette)
                    .full_width()
                    .active(false)
                    .disabled(false)
                    .on_click(|_, _, _| {})
                    .child("Label");
            }

            for surface in [IconButtonSurface::Ghost, IconButtonSurface::Bubble] {
                let _ = icon_button("test-icon-btn", Icon::Plus, palette)
                    .surface(surface)
                    .active(true)
                    .muted(true)
                    .pill()
                    .disabled(false)
                    .stop_propagation()
                    .hover_bg(palette.subtle)
                    .tooltip("Test")
                    .on_click(|_, _, _| {});
            }

            let _ = popover("test-popover", palette)
                .w(px(220.))
                .child(menu_section_label("SECTION", palette))
                .child(menu_divider(palette));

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
                    .disabled(false)
                    .shortcut("⌘K")
                    .on_mouse_move(|_, _, _| {})
                    .on_click(|_, _, _| {});
            }

            let _ = floating_pill(palette)
                .id("test-pill")
                .stop_propagation()
                .child(floating_pill_divider(palette));

            for tone in [StatusTone::Muted, StatusTone::Accent, StatusTone::Danger] {
                let _ = status_pill("Saved", Some(Icon::Check), tone, palette);
            }

            let _ = modal_shell("test-backdrop", "test-card", px(480.), palette)
                .on_dismiss(|_, _, _| {})
                .child(div());
        }
    }
}
