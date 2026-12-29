// Wrapper de escritorio de Daimon: envuelve el shell web y aporta lo que un PWA NO puede —
// las teclas globales (Alt+Z/X/C del acompañante, por el portal del
// sistema) y la pantallita flotante always-on-top que sobrevive a la ventana cerrada.
//
// Este archivo es SOLO el cableado. La lógica vive en:
//   actions  — allowlists (acciones, URLs) y armado de los scripts que se inyectan.
//   layout   — geometría de la ventana de la pantallita (tamaños y anclaje de la pantallita).
//   screen      — la ventana flotante y el intercambio con la principal.
//   commands — los comandos que invoca el shell por IPC.
//   tray / shortcuts — bandeja y teclas globales (holds: cuándo un atajo mantenido se soltó).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod actions;
mod capture;
mod clipboard;
mod browser;
mod browser_menu;
mod folder;
mod holds;
mod commands;
mod estela;
mod layout;
#[cfg(target_os = "linux")]
mod linux_layers;
#[cfg(target_os = "linux")]
mod linux_size;
mod open_in;
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
mod paquete;
mod python_helper;
mod screen;
mod shortcuts;
mod tray;
mod watchdog;
// El hook nativo de Windows no compila fuera de Windows, pero su decisión pura y sus tests sí:
// `test` deja que `cargo test` los corra en Linux y macOS.
#[cfg(any(windows, test))]
mod win_hotkeys;
// La captura nativa de Windows usa GDI, pero su conversión a JPEG es pura y se prueba en
// cualquier sistema (igual que la decisión de las teclas).
#[cfg(any(windows, test))]
mod win_capture;
// La estela nativa de Windows usa Win32, pero su máquina de estados y su color son puros y se
// prueban en cualquier sistema (igual que las teclas y la conversión de la captura).
#[cfg(any(windows, test))]
mod win_estela;
// En Windows, WebView2 pide permiso para el micrófono y bloquea el autoplay; el ajuste usa las
// interfaces COM de WebView2, así que sólo compila ahí (ver `win_webview.rs`).
#[cfg(windows)]
mod win_webview;

use tauri::{Manager, WindowEvent};

use screen::{
    ScreenCenter, ScreenOverlayState, ScreenParked, ScreenKeyboardWanted, ScreenSelectWanted, MAIN_WINDOW,
};

/// `daimon-desktop --summon`: si la app ya corre, la instancia nueva le pasa los
/// argumentos a la viva y muere (single-instance); si no corre, arranca y llama.
/// Es lo que corre la entrada del menú (`install-desktop-entry.sh`).
const SUMMON_FLAG: &str = "--summon";

/// Linux: bajo Wayland una app no puede fijar la posición de sus ventanas ni
/// capturar hotkeys globales; con XWayland sí. Y webkit2gtk con DMA-BUF deja la
/// ventana en negro en varias GPU (NVIDIA incluida).
///
/// `GDK_BACKEND` se fuerza SIEMPRE a x11: el 27/9/2026 la app, lanzada desde un
/// proceso que traía `GDK_BACKEND=wayland` (la app de Claude), corrió en
/// Wayland nativo y se congelaba al cambiar el color — la página seguía viva
/// pero la ventana dejaba de dibujarse. Un valor heredado de otro programa no
/// es una decisión para Daimon; para elegir otro backend a propósito está
/// `DAIMON_GDK_BACKEND`.
#[cfg(target_os = "linux")]
fn linux_env_defaults() {
    let chosen = std::env::var("DAIMON_GDK_BACKEND").ok();
    std::env::set_var("GDK_BACKEND", gdk_backend(chosen.as_deref()));
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// El backend de GDK que usa Daimon: el elegido en `DAIMON_GDK_BACKEND`, o x11.
///
/// Un `DAIMON_GDK_BACKEND=` vacío (o sólo espacios) cuenta como no elegido: si
/// no, `GDK_BACKEND` quedaba vacío y GTK volvía a decidir solo — justo lo que
/// este default existe para evitar.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn gdk_backend(chosen: Option<&str>) -> String {
    match chosen.map(str::trim) {
        Some(value) if !value.is_empty() => value.to_string(),
        _ => "x11".to_string(),
    }
}

/// El flag de Chromium que deja sonar la voz de Daimon sin que la persona haya hecho un gesto
/// en esa página (ver `configure_windows_autoplay`).
const AUTOPLAY_POLICY_ARG: &str = "--autoplay-policy=no-user-gesture-required";
/// Lo que wry pasa por defecto a WebView2 (`wry-0.55.1/src/webview2/mod.rs:297`): sin el menú
/// flotante al seleccionar ni SmartScreen. Se repite acá porque la variable de entorno puede
/// tener precedencia sobre lo que arma wry, y entonces se perderían.
const WRY_DEFAULT_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";

/// Los argumentos de navegador que ya hubiera, con la política de autoplay agregada UNA vez.
///
/// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` puede venir con flags de diagnóstico puestos a mano
/// (por ejemplo `--remote-debugging-port`), así que no se reemplaza: se conserva tal cual y sólo
/// se suma el de autoplay si todavía no está. Comparar por argumento entero evita confundirlo
/// con otra política de autoplay distinta.
#[cfg_attr(not(windows), allow(dead_code))]
fn with_autoplay_policy(existing: Option<&str>) -> String {
    let existing = existing.unwrap_or("");
    if existing.split_whitespace().any(|arg| arg == AUTOPLAY_POLICY_ARG) {
        return existing.to_string();
    }
    if existing.trim().is_empty() {
        format!("{WRY_DEFAULT_ARGS} {AUTOPLAY_POLICY_ARG}")
    } else {
        // `trim_end` sólo saca separadores de más; el resto de los argumentos queda intacto.
        format!("{} {AUTOPLAY_POLICY_ARG}", existing.trim_end())
    }
}

/// WebView2 decide el autoplay con los argumentos del navegador, no con una propiedad de la
/// ventana. `wry` arma los suyos en `wry-0.55.1/src/webview2/mod.rs:294-327` (si el builder no
/// los fija usa `--disable-features=...` y sólo agrega el autoplay si `attributes.autoplay`), pero
/// NO lee la variable de entorno. WebView2 sí la lee, y no está verificado si la suma a lo de wry
/// o lo reemplaza: por eso, si la variable está vacía, se ponen también los de wry
/// (`WRY_DEFAULT_ARGS`) y da igual cuál de las dos cosas haga. `WebviewWindowBuilder::additional_browser_args` no sirve acá: las ventanas del
/// config salen de `from_config` (`tauri-2.11.3/src/webview/webview_window.rs:150`) y ese campo
/// no existe en `WindowConfig`; tauri-runtime-wry sólo lo reenvía si alguien lo puso a mano
/// (`tauri-runtime-wry-2.11.3/src/lib.rs:5055`).
#[cfg(windows)]
fn configure_windows_autoplay() {
    let existing = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").ok();
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        with_autoplay_policy(existing.as_deref()),
    );
}

/// Lo que WebKitGTK bloquea por defecto y una app de escritorio local necesita:
///
/// - **Autoplay**: la voz de Marvin llega como audio sintetizado y se reproduce
///   sin que el usuario haya "gesticulado" en esa vuelta del event loop. Con la
///   política por defecto, `AudioContext` queda suspendido y el chat muestra
///   "The request is not allowed by the user agent…" en vez de hablar.
/// - **Micrófono**: el dictado usa `getUserMedia`/SpeechRecognition; sin
///   `enable-media-stream` y sin aprobar el permission request, WebKitGTK
///   deniega en silencio.
///
/// Todo el contenido del webview es NUESTRO (dist embebido o el Vite local):
/// aprobar los permisos acá no le abre nada a terceros.
/// Recargas automáticas permitidas si WebKit cierra la página, por ventana de tiempo.
#[cfg(target_os = "linux")]
const MAX_RELOADS_PER_WINDOW: usize = 3;
#[cfg(target_os = "linux")]
const RELOAD_WINDOW: std::time::Duration = std::time::Duration::from_secs(60);

#[cfg(target_os = "linux")]
fn configure_linux_webview(view: &webkit2gtk::WebView) {
    use webkit2gtk::{PermissionRequestExt, SettingsExt, WebViewExt};
    if let Some(settings) = view.settings() {
        settings.set_media_playback_requires_user_gesture(false);
        settings.set_enable_media_stream(true);
        settings.set_enable_webaudio(true);
        // La consola del webview sale por stdout del proceso: es la ÚNICA
        // ventana a los errores JS en release (sin devtools), y en una app
        // local el costo es cero. `journalctl --user` o el log del lanzador
        // la capturan.
        settings.set_enable_write_console_messages_to_stdout(true);
        // Diagnóstico de la app real (no del preview): con
        // DAIMON_WEBKIT_INSPECTOR=1 y WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9223
        // se puede mirar adentro de una ventana trabada sin recompilar. Apagado
        // por defecto: el usuario no ve devtools.
        // Vacía cuenta como no puesta, igual que DAIMON_GDK_BACKEND.
        let inspector = std::env::var("DAIMON_WEBKIT_INSPECTOR").is_ok_and(|v| !v.trim().is_empty());
        if inspector {
            settings.set_enable_developer_extras(true);
        }
    }
    view.connect_permission_request(|_, request| {
        request.allow();
        true
    });
    // Si WebKit cierra el proceso de la página (se vio el 27/9: salida limpia en
    // medio del uso, la ventana quedaba mostrando el último cuadro sin
    // responder), se deja el motivo en el log y se recarga: mejor volver a
    // cargar que quedar trabada. El motivo es lo que falta para la causa raíz.
    // Con tope: si la página se cae una y otra vez, recargar sin fin sería un
    // bucle que come CPU y entierra el motivo en el log.
    let recent = std::rc::Rc::new(std::cell::RefCell::new(Vec::<std::time::Instant>::new()));
    view.connect_web_process_terminated(move |view, reason| {
        let now = std::time::Instant::now();
        let mut recent = recent.borrow_mut();
        recent.retain(|t| now.duration_since(*t) < RELOAD_WINDOW);
        if recent.len() >= MAX_RELOADS_PER_WINDOW {
            eprintln!(
                "daimon: WebKit cerró el proceso de la página ({reason:?}) {} veces en {}s; no se recarga más",
                recent.len() + 1,
                RELOAD_WINDOW.as_secs()
            );
            return;
        }
        recent.push(now);
        eprintln!("daimon: WebKit cerró el proceso de la página ({reason:?}); recargando");
        view.reload();
    });
}

/// Windows: la captura GDI y la estela asumen coordenadas FÍSICAS de pantalla (las de
/// `MONITORINFO`), y los tamaños de ventana de Tauri van en píxeles lógicos. Eso sólo cuadra con
/// el proceso declarado per-monitor DPI aware. El manifiesto de la app no lo fija, así que se
/// declara acá, antes de crear ninguna ventana: sin esto la asunción de los comentarios de
/// `win_capture.rs`/`win_estela.rs` no la sostiene nada y la geometría se corre sin aviso.
/// `ERROR_ACCESS_DENIED` (0x80070005) es "ya estaba fijado" y no es un fallo.
#[cfg(windows)]
fn declare_dpi_awareness() {
    use windows::Win32::UI::HiDpi::{
        SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    };

    match unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) } {
        Ok(()) => {}
        Err(error) if error.code().0 as u32 == 0x8007_0005 => {}
        Err(error) => eprintln!(
            "[daimon] DPI: no se pudo declarar per-monitor v2 (0x{:08X}); la captura y la estela pueden desalinearse",
            error.code().0
        ),
    }
}

/// Los puertos de los servicios, dichos por quien abre la ventana. Una app ya compilada no puede
/// llevarlos adentro: la instalada usa otros si los suyos están ocupados. Sólo para las páginas
/// propias: el navegador incrustado abre sitios ajenos y no tienen por qué saberlos.
fn ports_script(read: impl Fn(&str) -> Option<String>) -> String {
    const PORTS: [(&str, &str); 7] = [
        ("host", "DAIMON_HOST_PORT"),
        ("python", "DAIMON_HOST_PYTHON_PORT"),
        ("tts", "DAIMON_VOICE_PORT"),
        ("whisper", "DAIMON_WHISPER_PORT"),
        ("llm", "DAIMON_LLM_PORT"),
        ("mismemViewer", "DAIMON_MISMEM_VIEWER_PORT"),
        ("dControl", "DAIMON_D_CONTROL_PORT"),
    ];
    let known: Vec<String> = PORTS
        .iter()
        .filter_map(|(name, key)| {
            let port = read(key)?.trim().parse::<u16>().ok().filter(|port| *port != 0)?;
            Some(format!("{name}:{port}"))
        })
        .collect();
    if known.is_empty() {
        return String::new();
    }
    format!(
        "if(location.protocol==='tauri:'||location.hostname==='tauri.localhost')window.__DAIMON_PORTS__={{{}}};",
        known.join(",")
    )
}

fn ports_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let script = ports_script(|key| std::env::var(key).ok());
    tauri::plugin::Builder::new("puertos").js_init_script(script).build()
}

#[cfg(test)]
mod ports_tests {
    use super::ports_script;

    #[test]
    fn solo_entran_puertos_y_solo_en_las_paginas_propias() {
        let script = ports_script(|key| match key {
            "DAIMON_HOST_PORT" => Some("18180".into()),
            "DAIMON_VOICE_PORT" => Some(" 17869 ".into()),
            "DAIMON_LLM_PORT" => Some("8000};alert(1)//".into()),
            "DAIMON_WHISPER_PORT" => Some("0".into()),
            _ => None,
        });
        assert!(script.ends_with("window.__DAIMON_PORTS__={host:18180,tts:17869};"));
        assert!(script.starts_with("if(location.protocol==='tauri:'"));
        assert_eq!(ports_script(|_| None), "");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    linux_env_defaults();
    // Antes de armar la app: `ports_plugin` lee los puertos del entorno.
    #[cfg(windows)]
    paquete::open();
    // Antes de crear ninguna ventana: la geometría de la captura y la estela depende de esto.
    #[cfg(windows)]
    declare_dpi_awareness();
    // Antes de crear ninguna ventana: WebView2 lee la variable al armar su entorno.
    #[cfg(windows)]
    configure_windows_autoplay();
    let summon_on_start = std::env::args().any(|a| a == SUMMON_FLAG);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|a| a == SUMMON_FLAG) {
                screen::summon_main(app);
            } else {
                screen::show_main(app);
            }
        }))
        .plugin(ports_plugin())
        .manage(ScreenOverlayState::new())
        .manage(ScreenCenter::new())
        .manage(ScreenParked::new())
        .manage(ScreenKeyboardWanted::new())
        .manage(shortcuts::ShortcutKeysDown::new())
        .manage(ScreenSelectWanted::new())
        .manage(shortcuts::ShortcutHelper::new())
        .manage(shortcuts::ShortcutsState::new())
        .manage(estela::EstelaHelper::new())
        .invoke_handler(tauri::generate_handler![
            browser::browser_open,
            browser::browser_set_bounds,
            browser::browser_close,
            browser::browser_history,
            browser::browser_set_visible,
            browser::browser_pick,
            browser::browser_pick_stop,
            browser::browser_set_zoom,
            browser_menu::browser_pick_html,
            browser_menu::browser_open_external,
            browser_menu::browser_capture,
            browser_menu::browser_save_capture,
            browser_menu::browser_clear_data,
            browser_menu::browser_load_cookies,
            folder::pick_folder,
            clipboard::read_clipboard_image,
            open_in::installed_programs,
            open_in::open_folder_in,
            open_in::open_session_window,
            commands::set_screen_chat_open,
            commands::screen_want_keyboard,
            capture::capture_screens,
            capture::screen_capture_native,
            capture::screen_capture_ready,
            capture::screen_permission,
            capture::forget_screen_permission,
            commands::send_screen_chat,
            commands::send_screen_frame,
            commands::dispatch_screen_action,
            commands::set_screen_overlay_enabled,
            commands::open_external_url,
            commands::open_terminal_link,
            commands::open_artifact_in_browser,
            commands::approval_secret,
            commands::approval_available,
            shortcuts::shortcuts_state,
            estela::estela_ready,
            estela::estela_start,
            estela::estela_stop
        ])
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            for label in [MAIN_WINDOW, screen::SCREEN_WINDOW] {
                if let Some(window) = app.get_webview_window(label) {
                    let _ = window.with_webview(|webview| {
                        configure_linux_webview(&webview.inner());
                    });
                }
            }
            // Windows: WebView2 no tiene un `configure` de una sola llamada equivalente al de
            // WebKitGTK; hay que engancharse al `PermissionRequested` de cada webview.
            #[cfg(windows)]
            for label in [MAIN_WINDOW, screen::SCREEN_WINDOW] {
                if let Some(window) = app.get_webview_window(label) {
                    let _ = window.with_webview(|webview| {
                        win_webview::configure(&webview);
                    });
                }
            }
            tray::build(app)?;
            watchdog::spawn(app.handle().clone());
            shortcuts::listen_companion(app.handle());
            // La principal nace oculta (`tauri.conf.json`) y se muestra recién acá. tao muestra
            // la ventana ANTES de sacarle las decoraciones; GNOME alcanzaba a pedirle un marco a
            // `mutter-x11-frames` y ese marco quedaba huérfano. Con el marco huérfano la ventana
            // no se dejaba mover: al apretar la barra se iba al fondo (21/11/2026). Oculta, las
            // decoraciones se sacan antes de que GNOME la vea.
            if let Some(main) = app.get_webview_window(MAIN_WINDOW) {
                // Antes de mostrarla: sin esto el Navegador se queda con media ventana.
                #[cfg(target_os = "linux")]
                if let Err(error) = linux_layers::install(&main) {
                    eprintln!("No se pudo preparar el lugar del Navegador: {error}");
                }
                let _ = main.show();
                let _ = main.set_focus();
                // Si el sistema la agranda y GTK no se entera, se corrige sola (ver `linux_size`).
                #[cfg(target_os = "linux")]
                linux_size::watch(&main);
            }
            if summon_on_start {
                screen::summon_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            let app = window.app_handle();
            let overlay_active = || window.state::<ScreenOverlayState>().is_enabled();

            match event {
                // Cerrar la ventana NO mata a Daimon ni la destruye: se esconde, y la app sigue
                // en la bandeja (salir es «Salir», ahí). Antes sólo se escondía con Daimon
                // afuera; guardado, se destruía y la app quedaba viva sin ventana: «Abrir
                // Daimon», el lanzador y los atajos no tenían qué mostrar ni quién los atendiera.
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.hide();
                    if screen::on_main_close(overlay_active()) == screen::MainClose::HideAndBringTheScreen {
                        screen::show(app);
                    }
                }
                // Windows no emite un evento propio de "minimizada": el foco es la única señal.
                // Al perderlo reafirmamos la pantallita; al recuperarlo NO la escondemos (durante el
                // screen-share es la única a nivel SO), solo la plegamos para que no tape la app.
                WindowEvent::Focused(true) => screen::collapse(app),
                WindowEvent::Focused(false) if overlay_active() => screen::show(app),
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running the Daimon desktop app");
}

#[cfg(test)]
mod tests {
    use super::{gdk_backend, with_autoplay_policy};

    /// El flag exacto que WebView2/Chromium entienden. Se busca como argumento entero: un
    /// `--autoplay-policy=otra-cosa` no cuenta como ya puesto.
    const AUTOPLAY: &str = "--autoplay-policy=no-user-gesture-required";

    #[test]
    fn sin_argumentos_previos_quedan_los_de_wry_y_la_politica_de_autoplay() {
        let fresh = format!("{} {AUTOPLAY}", super::WRY_DEFAULT_ARGS);
        assert_eq!(with_autoplay_policy(None), fresh);
        assert_eq!(with_autoplay_policy(Some("")), fresh);
        assert_eq!(with_autoplay_policy(Some("   ")), fresh);
    }

    #[test]
    fn los_argumentos_que_ya_estaban_se_conservan_antes_del_autoplay() {
        assert_eq!(
            with_autoplay_policy(Some("--disable-gpu --foo=bar ")),
            format!("--disable-gpu --foo=bar {AUTOPLAY}")
        );
    }

    #[test]
    fn el_autoplay_no_se_duplica_si_ya_estaba() {
        assert_eq!(with_autoplay_policy(Some(AUTOPLAY)), AUTOPLAY);
        assert_eq!(
            with_autoplay_policy(Some(format!("--foo {AUTOPLAY} --bar").as_str())),
            format!("--foo {AUTOPLAY} --bar")
        );
    }

    #[test]
    fn una_politica_distinta_no_cuenta_como_ya_puesta() {
        assert_eq!(
            with_autoplay_policy(Some("--autoplay-policy=user-gesture-required")),
            format!("--autoplay-policy=user-gesture-required {AUTOPLAY}")
        );
    }

    /// Una ventana sin decoraciones que nace a la vista deja un marco huérfano en GNOME (ver
    /// `setup`): toda la que declare `decorations: false` tiene que nacer oculta.
    #[test]
    fn las_ventanas_sin_marco_nacen_ocultas() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert!(!windows.is_empty());
        for window in windows {
            if window["decorations"] == serde_json::Value::Bool(false) {
                assert_eq!(window["visible"], serde_json::Value::Bool(false), "ventana {}", window["label"]);
            }
        }
    }

    #[test]
    fn sin_eleccion_es_x11() {
        assert_eq!(gdk_backend(None), "x11");
    }

    #[test]
    fn vacio_o_espacios_cuenta_como_no_elegido() {
        assert_eq!(gdk_backend(Some("")), "x11");
        assert_eq!(gdk_backend(Some("   ")), "x11");
    }

    #[test]
    fn la_eleccion_explicita_manda() {
        assert_eq!(gdk_backend(Some("wayland")), "wayland");
        assert_eq!(gdk_backend(Some(" wayland ")), "wayland");
    }
}
