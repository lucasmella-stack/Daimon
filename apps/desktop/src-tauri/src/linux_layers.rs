//! El Navegador encima de la app, en Linux. Tauri pone cada webview hija en la misma `GtkBox` que
//! la de la app: se repartían la ventana por la mitad y la posición pedida no contaba (23/12/2026).
//! Acá la webview de la app pasa a una `GtkOverlay`, y la del Navegador va en una capa sobre ella.

use std::cell::Cell;

use gtk::prelude::*;

thread_local! {
    /// Dónde va el Navegador: es uno solo, y GTK corre en un solo hilo.
    static PLACE: Cell<(i32, i32, i32, i32)> = const { Cell::new((0, 0, 1, 1)) };
}

/// Pasa lo que hay en la ventana a una capa de base. Se llama una vez, con la ventana escondida:
/// mover una webview a la vista la haría pestañear.
pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let vbox = window.default_vbox()?;
    let overlay = gtk::Overlay::new();
    // La medida exacta: por su cuenta, GTK no deja una webview más angosta de lo que ya fue.
    overlay.connect_get_child_position(|_, _| {
        let (x, y, width, height) = PLACE.get();
        Some(gtk::Rectangle::new(x, y, width, height))
    });
    for child in vbox.children() {
        if child.is::<webkit2gtk::WebView>() {
            vbox.remove(&child);
            overlay.add(&child);
        }
    }
    vbox.pack_start(&overlay, true, true, 0);
    overlay.show();
    Ok(())
}

/// Pone la webview en su rectángulo, en píxeles lógicos de la ventana.
pub fn place(webview: &webkit2gtk::WebView, x: f64, y: f64, width: f64, height: f64) {
    let parent = webview.parent();
    // Recién creada, Tauri la dejó en la caja, al lado de la capa.
    if let Some(vbox) = parent.as_ref().and_then(|parent| parent.downcast_ref::<gtk::Box>()) {
        if let Some(overlay) = vbox.children().into_iter().find_map(|child| child.downcast::<gtk::Overlay>().ok()) {
            vbox.remove(webview);
            overlay.add_overlay(webview);
        }
    }
    // Se redondean los bordes y no el tamaño: así no queda una línea entre la página y el panel.
    let (left, top) = (x.round() as i32, y.round() as i32);
    let (right, bottom) = ((x + width).round() as i32, (y + height).round() as i32);
    PLACE.set((left, top, (right - left).max(1), (bottom - top).max(1)));
    webview.queue_resize();
}
