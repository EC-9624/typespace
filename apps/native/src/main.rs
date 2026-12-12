mod config;
mod editor;
mod icons;
mod icons_generated;
mod schema;
mod shell;
mod sync;
mod text_input;
mod theme;
mod theme_tokens;
mod ui;
mod workspace;

use gpui::{prelude::*, *};
use shell::{AppShell, NewPage, OpenSearch, Quit, ResetWorkspace, ToggleSidebar, ToggleTheme};

fn main() {
    gpui_platform::application().run(|cx: &mut App| {
        cx.bind_keys([
            KeyBinding::new("cmd-\\", ToggleSidebar, None),
            KeyBinding::new("ctrl-\\", ToggleSidebar, None),
            KeyBinding::new("cmd-k", OpenSearch, None),
            KeyBinding::new("ctrl-k", OpenSearch, None),
            KeyBinding::new("cmd-n", NewPage, None),
            KeyBinding::new("ctrl-n", NewPage, None),
            KeyBinding::new("cmd-shift-l", ToggleTheme, None),
            KeyBinding::new("cmd-q", Quit, None),
        ]);

        cx.set_menus(vec![
            Menu {
                name: "Typespace".into(),
                items: vec![
                    MenuItem::action("Reset to Welcome Notes", ResetWorkspace),
                    MenuItem::separator(),
                    MenuItem::action("Quit Typespace", Quit),
                ],
                disabled: false,
            },
            Menu {
                name: "File".into(),
                items: vec![
                    MenuItem::action("New Page", NewPage),
                    MenuItem::action("Search Notes…", OpenSearch),
                ],
                disabled: false,
            },
            Menu {
                name: "View".into(),
                items: vec![
                    MenuItem::action("Toggle Sidebar", ToggleSidebar),
                    MenuItem::action("Toggle Light / Dark Mode", ToggleTheme),
                ],
                disabled: false,
            },
        ]);

        let bounds = Bounds::centered(None, size(px(1160.), px(760.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitlebarOptions {
                    title: Some("Typespace".into()),
                    #[cfg(target_os = "macos")]
                    appears_transparent: true,
                    #[cfg(target_os = "macos")]
                    traffic_light_position: Some(point(px(14.), px(15.))),
                    ..Default::default()
                }),
                #[cfg(target_os = "macos")]
                app_owns_titlebar_drag: true,
                ..Default::default()
            },
            |window, cx| cx.new(|cx| AppShell::new(window, cx)),
        )
        .expect("failed to open Typespace GPUI window");

        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();

        cx.activate(true);
    });
}
