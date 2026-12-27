//! Contrato PURO entre la pantallita y la app: qué acciones se aceptan, qué URLs externas se
//! pueden abrir y cómo se arma el script que se inyecta en el webview.
//!
//! Vive separado de Tauri a propósito: todo esto es lógica de seguridad (allowlists) y de
//! escapado, o sea justo lo que hay que poder testear sin levantar una ventana.

/// Nombre del CustomEvent con el que el Rust le pasa al shell (ventana principal) el texto
/// que escribiste en la pantallita.
pub const EVENT_SCREEN_CHAT: &str = "daimon-screen-chat";
/// Un cuadro de pantalla capturado EN la pantallita, rumbo al chat principal.
pub const EVENT_SCREEN_FRAME: &str = "daimon-screen-frame";

/// Lo que la pantallita le pide a la app; lo escucha `useExternalScreenActions` en la ventana principal.
pub const EVENT_EXTERNAL_SCREEN_ACTION: &str = "daimon-external-screen-action";

/// Aviso a la ventana de la pantallita de que pliegue su UI (la caja, la estela) porque la app volvió al frente.
pub const EVENT_SCREEN_COLLAPSE: &str = "daimon-screen-collapse";

/// Aviso a la ventana de la pantallita de que la guardaron: lo que tuviera en marcha (una
/// cuenta para señalar, una captura) no sigue, y la próxima vez arranca limpia. Hace falta
/// porque esconder la ventana no reinicia su página.
pub const EVENT_SCREEN_RESET: &str = "daimon-screen-reset";

/// Un atajo global, hacia la ventana principal: el detalle dice cuál (`shortcuts.rs`).
pub const EVENT_SHORTCUT: &str = "daimon-shortcut";
/// Qué atajos del acompañante aprobó el sistema (o por qué no): JSON con `bound` y `failed`.
pub const EVENT_SHORTCUTS_STATE: &str = "daimon-shortcuts-state";

/// El atajo de escribirle, hacia la pantallita: que abra la caja.
pub const EVENT_SCREEN_WRITE: &str = "daimon-screen-write";

/// El atajo de traer a Daimon, hacia la pantallita: que arranque ya a marcar sobre la pantalla.
pub const EVENT_SCREEN_SELECT: &str = "daimon-screen-select";

/// Lo que dibuja la estela, hacia la pantallita: un JSON de `estela::EstelaEvent`.
pub const EVENT_ESTELA: &str = "daimon-estela";

/// Aviso a la pantallita de que acaba de aparecer. El Rust la muestra siempre en compacta:
/// si su página ya tenía algo abierto, vuelve a pedir su tamaño.
pub const EVENT_SCREEN_SHOWN: &str = "daimon-screen-shown";

/// Llamar a Daimon desde afuera (hotkey global, bandeja, `--summon`): un evento
/// propio, no una tecla simulada. Así el atajo de la app (configurable) y el del
/// escritorio no tienen que coincidir para que la pantallita aparezca.
pub const SUMMON_JS: &str = "window.dispatchEvent(new CustomEvent('daimon-screen-summon'));";

/// Lo que la pantallita puede pedirle a la app. Es un ALLOWLIST: lo que llega por IPC es texto
/// arbitrario y termina inyectado en un webview, así que lo que no está acá no pasa.
///
/// Cada variante tiene su `case` en el switch de `daimon-external-screen-action` (App.tsx): si
/// agregás una acá sin receptor allá, el usuario aprieta el botón y no pasa nada.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScreenAction {
    Voice,
    VoiceStop,
    Dictate,
    Close,
}

impl ScreenAction {
    pub fn parse(raw: &str) -> Option<Self> {
        Some(match raw {
            "voice" => Self::Voice,
            "voice-stop" => Self::VoiceStop,
            "dictate" => Self::Dictate,
            "close" => Self::Close,
            _ => return None,
        })
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Voice => "voice",
            Self::VoiceStop => "voice-stop",
            Self::Dictate => "dictate",
            Self::Close => "close",
        }
    }

    /// La voz y el dictado viven EN la pantallita: Daimon te habla y te escucha desde donde la
    /// dejaste, y el input del dictado también está ahí. Esconder la pantallita sería sacarte de
    /// la pantalla lo único que estás mirando.
    pub fn keeps_screen(self) -> bool {
        matches!(self, Self::Voice | Self::VoiceStop | Self::Dictate)
    }
}

/// Único destino externo permitido: el login por dispositivo de GitHub.
///
/// La comparación es EXACTA a propósito. La URL sale de la red (`verification_uri` de la
/// respuesta de GitHub) y termina en un `spawn` del navegador del sistema: cualquier
/// flexibilidad acá (prefijos, subdominios, query libre) es un "abrí lo que quieras" con los
/// permisos del usuario.
const ALLOWED_EXTERNAL_URLS: [&str; 2] = [
    "https://github.com/login/device",
    "https://github.com/login/device/",
];

pub fn is_allowed_external_url(url: &str) -> bool {
    ALLOWED_EXTERNAL_URLS.contains(&url)
}

/// Largo máximo de un enlace de la terminal: más que eso no es una dirección que alguien lea.
const MAX_TERMINAL_LINK_CHARS: usize = 2048;

/// Un enlace que la persona tocó en la Terminal y se puede abrir en el navegador del sistema.
///
/// La salida de una terminal la escribe cualquiera (un `curl`, un `cat` de un archivo ajeno), así
/// que la dirección no es de confianza: sólo `https`, con un dominio, sin usuario ni clave
/// adelante (`https://banco.com@malo.co` se lee como el banco y va a otro lado) y sin caracteres
/// de control. Va como ÚNICO argumento del lanzador, nunca por un shell. El shell pide antes la
/// confirmación mostrando el dominio.
pub fn is_openable_terminal_link(url: &str) -> bool {
    if url.len() > MAX_TERMINAL_LINK_CHARS || url.chars().any(char::is_control) {
        return false;
    }
    let Ok(parsed) = tauri::Url::parse(url) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        // `domain()` no devuelve nada para una IP: los servicios de Daimon viven en 127.0.0.1.
        && parsed.domain().is_some_and(is_public_looking_domain)
}

/// Un dominio de afuera: con un punto en el medio y que no sea esta máquina. `localhost.` (con
/// el punto final) y `algo.localhost` resuelven acá igual que `localhost`.
fn is_public_looking_domain(domain: &str) -> bool {
    let domain = domain.trim_end_matches('.').to_ascii_lowercase();
    domain.contains('.') && domain != "localhost" && !domain.ends_with(".localhost")
}

/// Arma el `dispatchEvent` de un CustomEvent del DOM.
///
/// El detalle va serializado con serde_json y no concatenado: el texto lo escribe el usuario
/// en la pantallita y se ejecuta como JS en la otra ventana — pegarlo a mano es una inyección
/// esperando a pasar (una comilla alcanza).
pub fn custom_event_script(name: &str, detail: Option<&str>) -> Result<String, serde_json::Error> {
    let name = serde_json::to_string(name)?;
    Ok(match detail {
        Some(detail) => format!(
            "window.dispatchEvent(new CustomEvent({},{{detail:{}}}));",
            name,
            serde_json::to_string(detail)?
        ),
        None => format!("window.dispatchEvent(new CustomEvent({}));", name),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_action_the_shell_can_send() {
        for raw in ["voice", "voice-stop", "dictate", "close"] {
            let action = ScreenAction::parse(raw).expect("acción conocida");
            assert_eq!(action.as_str(), raw, "el round-trip tiene que ser estable");
        }
    }

    #[test]
    fn rejects_unknown_actions() {
        // chat, capture, realtime y theme eran del tablero de seis teclas (se fue el 6/10): la
        // pantallita ya no los manda, así que tampoco pasan.
        for raw in [
            "",
            "pin",
            "CHAT",
            "close;drop",
            "eval",
            " voice",
            "chat",
            "capture",
            "realtime",
            "theme",
        ] {
            assert!(ScreenAction::parse(raw).is_none(), "{raw} no debería pasar");
        }
    }

    #[test]
    fn voice_and_dictation_keep_the_screen_and_never_steal_focus() {
        for action in [
            ScreenAction::Voice,
            ScreenAction::VoiceStop,
            ScreenAction::Dictate,
        ] {
            assert!(action.keeps_screen());
        }
    }

    #[test]
    fn close_hides_the_screen() {
        assert!(!ScreenAction::Close.keeps_screen());
    }

    #[test]
    fn only_the_github_device_login_is_allowed() {
        assert!(is_allowed_external_url("https://github.com/login/device"));
        assert!(is_allowed_external_url("https://github.com/login/device/"));
    }

    #[test]
    fn a_terminal_link_opens_only_if_it_is_plain_https_to_a_domain() {
        for url in [
            "https://claude.com/cai/oauth/authorize?code=true&client_id=abc&state=x_y-z",
            "https://github.com/lucasmella-stack/Daimon/pull/600",
            "https://docs.rs/regex/latest/regex/#syntax",
        ] {
            assert!(is_openable_terminal_link(url), "{url} debería abrirse");
        }
        let long = format!(
            "https://ejemplo.com/{}",
            "a".repeat(MAX_TERMINAL_LINK_CHARS)
        );
        for url in [
            "http://ejemplo.com/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost/",
            "https://banco.com@malo.co/entrar",
            "https://usuario:clave@ejemplo.com/",
            "https://127.0.0.1:8180/v1/config",
            "https://localhost/",
            "https://localhost./",
            "https://app.localhost/",
            "https://APP.LocalHost./",
            "https://ejemplo.com/\u{85}",
            "https://ejemplo.com/\u{1b}[31m",
            "https://ejemplo.com/\nrm -rf",
            "--help",
            "",
            long.as_str(),
        ] {
            assert!(
                !is_openable_terminal_link(url),
                "{url:?} NO debería abrirse"
            );
        }
    }

    #[test]
    fn rejects_lookalike_and_hostile_urls() {
        for url in [
            "http://github.com/login/device",
            "https://github.com/login/device?next=/evil",
            "https://github.com.evil.co/login/device",
            "https://evil.co/https://github.com/login/device",
            "https://github.com/login/device/../../settings",
            "file:///C:/Windows/System32/cmd.exe",
            "",
        ] {
            assert!(!is_allowed_external_url(url), "{url} NO debería permitirse");
        }
    }

    /// Escribir `");alert(1);//` en el input de la pantallita NO puede escaparse del string y
    /// correr como JS en la ventana principal.
    #[test]
    fn escapes_the_detail_instead_of_concatenating_it() {
        let script = custom_event_script(EVENT_SCREEN_CHAT, Some(r#"");alert(1);//"#)).expect("s");
        assert_eq!(
            script,
            r#"window.dispatchEvent(new CustomEvent("daimon-screen-chat",{detail:"\");alert(1);//"}));"#
        );
    }

    #[test]
    fn escapes_quotes_and_newlines_from_the_screen_input() {
        let script =
            custom_event_script(EVENT_SCREEN_CHAT, Some("dice \"hola\"\nchau")).expect("s");
        assert!(script.contains(r#"\"hola\""#), "{script}");
        assert!(script.contains("\\n"), "{script}");
        assert!(
            !script.contains('\n'),
            "un salto real cortaría el script: {script}"
        );
    }

    #[test]
    fn builds_a_detail_less_event_for_the_collapse() {
        let script = custom_event_script(EVENT_SCREEN_COLLAPSE, None).expect("script");
        assert_eq!(
            script,
            "window.dispatchEvent(new CustomEvent(\"daimon-screen-collapse\"));"
        );
    }
}
