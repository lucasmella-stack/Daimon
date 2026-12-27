//! Lo que la WebView2 de Windows no permite de fábrica: dictado y portapapeles.
//!
//! En Linux `main.rs::configure_linux_webview` aprueba TODOS los permisos del webview porque su
//! contenido es nuestro. Windows es más delicado: WebView2 muestra su propio diálogo nativo cada
//! vez que una página pide micrófono y, si la ventana no está al frente, lo niega en silencio (el
//! dictado y Alt+Z se quedaban sin voz). Acá se engancha `PermissionRequested` para aprobar sólo
//! los permisos que Daimon usa de verdad; el resto (cámara, ubicación, notificaciones…) sigue el
//! camino por defecto del navegador. Aprobar todo abriría permisos que la app ni siquiera pide, y
//! este webview también carga prototipos y páginas del navegador incrustado (ver `browser.rs`).

use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    },
    PermissionRequestedEventHandler,
};

/// Deja la webview de una ventana con el micrófono y la lectura del portapapeles aprobados.
///
/// Se llama una vez por ventana, después de que Tauri la creó y antes de que la persona pueda
/// interactuar con ella. Los errores se cuentan en el log y NO tumban la app: sin este ajuste el
/// dictado sigue funcionando con el diálogo nativo de WebView2; matar la ventana por un permiso
/// sería peor.
pub fn configure(webview: &tauri::webview::PlatformWebview) {
    // `controller()` es la interfaz COM del control; el CoreWebView2 de verdad está detrás.
    let controller = webview.controller();
    let core = match unsafe { controller.CoreWebView2() } {
        Ok(core) => core,
        Err(error) => {
            eprintln!(
                "[daimon] webview: no se pudo obtener el CoreWebView2 (HRESULT 0x{:08X})",
                error.code().0
            );
            return;
        }
    };

    let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
        unsafe { args.PermissionKind(&mut kind)? };
        if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
            || kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
        {
            // Sólo el estado; el resto de los permisos queda sin tocar para que WebView2 decida
            // como siempre.
            unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)? };
        }
        Ok(())
    }));

    let mut token = 0i64;
    if let Err(error) = unsafe { core.add_PermissionRequested(&handler, &mut token) } {
        eprintln!(
            "[daimon] webview: no se pudo enganchar PermissionRequested (HRESULT 0x{:08X})",
            error.code().0
        );
    }
}
