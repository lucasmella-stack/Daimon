//! Icono de bandeja: la app se sigue usando aunque la ventana esté cerrada/oculta.

use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    App,
};

use crate::screen;

pub fn build(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "Abrir Daimon", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    TrayIconBuilder::with_id("daimon")
        .icon(
            app.default_window_icon()
                .expect("missing bundled icon")
                .clone(),
        )
        .tooltip("Daimon")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            // Abrir es abrir: llamarlo para hablarle es Alt+Z.
            "show" => screen::show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}
