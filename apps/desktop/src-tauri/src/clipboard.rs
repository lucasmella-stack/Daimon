//! Pegar una imagen en los inputs (Ctrl+V, 28/10). WebKitGTK 2.52 deja vacío el `clipboardData`
//! del evento `paste` cuando lo copiado es una imagen: con `image/png` en el portapapeles, la
//! página ve `types: []`. Darle a la página acceso al portapapeles (`javascript-can-access-
//! clipboard`) lo resolvería, pero también se lo daría a los iframes con HTML del modelo. Por eso
//! la página pide la imagen con este comando, y sólo cuando se pegó y no llegó nada.

/// Un PNG más grande no se adjunta: ni el modelo ni el host necesitan tanto.
#[cfg(any(target_os = "linux", test))]
pub const MAX_PNG_BYTES: usize = 25 * 1024 * 1024;

/// El PNG del portapapeles en base64; `None` si no había imagen o pasa del tope.
#[cfg(any(target_os = "linux", test))]
pub fn encode_png(png: Option<Vec<u8>>) -> Option<String> {
    use base64::Engine as _;
    png.filter(|bytes| !bytes.is_empty() && bytes.len() <= MAX_PNG_BYTES)
        .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Pide la imagen al portapapeles de GTK. Corre en el hilo principal; `done` recibe el PNG.
#[cfg(target_os = "linux")]
pub fn request_png(done: impl FnOnce(Option<Vec<u8>>) + 'static) {
    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    clipboard.request_image(move |_, image| {
        done(image.and_then(|pixbuf| pixbuf.save_to_bufferv("png", &[]).ok()));
    });
}

#[tauri::command]
pub async fn read_clipboard_image(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            request_png(move |png| {
                let _ = tx.send(png);
            })
        })
        .map_err(|error| format!("No se pudo leer el portapapeles: {error}"))?;
        let png = tauri::async_runtime::spawn_blocking(move || {
            rx.recv_timeout(std::time::Duration::from_secs(3))
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|_| "El portapapeles no contestó a tiempo".to_string())?;
        Ok(encode_png(png))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::{encode_png, MAX_PNG_BYTES};

    #[test]
    fn a_png_travels_as_base64() {
        assert_eq!(encode_png(Some(b"ABC".to_vec())).as_deref(), Some("QUJD"));
    }

    #[test]
    fn nothing_empty_or_too_big_is_not_an_image() {
        assert_eq!(encode_png(None), None);
        assert_eq!(encode_png(Some(Vec::new())), None);
        assert_eq!(encode_png(Some(vec![0; MAX_PNG_BYTES + 1])), None);
    }

    /// El camino de GTK de verdad. Necesita un display: correrlo en uno aislado para no tocar el
    /// portapapeles de nadie, p. ej. `broadwayd :7 &` y
    /// `GDK_BACKEND=broadway BROADWAY_DISPLAY=:7 cargo test clipboard -- --ignored`.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore]
    fn reads_the_image_on_the_gtk_clipboard() {
        use gtk::gdk_pixbuf::{Colorspace, Pixbuf};
        gtk::init().expect("hace falta un display (ver el comentario)");
        let image = Pixbuf::new(Colorspace::Rgb, false, 8, 4, 3).unwrap();
        image.fill(0x3366aaff);
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).set_image(&image);
        let got = std::rc::Rc::new(std::cell::RefCell::new(None));
        let keep = got.clone();
        super::request_png(move |png| {
            *keep.borrow_mut() = png;
            // Con el portapapeles en este mismo proceso, GTK contesta antes de entrar al loop.
            if gtk::main_level() > 0 {
                gtk::main_quit();
            }
        });
        if got.borrow().is_none() {
            gtk::main();
        }
        let png = got.borrow_mut().take().expect("no llegó ninguna imagen");
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }
}
