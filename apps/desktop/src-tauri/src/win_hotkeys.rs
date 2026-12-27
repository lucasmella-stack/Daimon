//! Atajos globales de Windows con un hook de teclado de bajo nivel.
//!
//! En Linux los atajos llegan del portal por el ayudante de Python; acá no hay portal: Windows
//! deja que una app mire el teclado de todo el sistema con `WH_KEYBOARD_LL`, pero sólo si el hilo
//! que instala el hook tiene su propio bucle de mensajes. Por eso el hook vive en un hilo aparte
//! y le manda a `shortcuts.rs` las mismas líneas de texto que escribe el ayudante de Linux.

use std::collections::BTreeSet;

use crate::shortcuts::SHORTCUTS;

#[cfg(windows)]
use std::sync::{mpsc::Sender, Mutex, OnceLock};

#[cfg(windows)]
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage,
    UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_ALTDOWN, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP,
    WM_SYSKEYDOWN, WM_SYSKEYUP,
};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
};

/// Una tecla que no existe en ningún teclado (0xE8 no está asignada): se manda sola para que
/// Windows no tome el Alt soltado como un toque de Alt. Ver `mask_alt`.
#[cfg(windows)]
const MASK_KEY: VIRTUAL_KEY = VIRTUAL_KEY(0xE8);

/// Las teclas que este hook reconoce como atajo y que están apretadas ahora.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct KeyboardState {
    pressed: BTreeSet<u32>,
}

/// Qué hacer con una tecla: la línea que hay que mandar (si es un atajo) y si hay que tragarla
/// para que no llegue a la app con foco.
#[derive(Debug, PartialEq, Eq)]
pub struct Decision {
    pub line: Option<String>,
    pub swallow: bool,
}

impl Decision {
    fn pass() -> Self {
        Self {
            line: None,
            swallow: false,
        }
    }
}

/// La letra de un trigger de `SHORTCUTS` (`"ALT+z"` -> `'Z'`). El código virtual de Windows para
/// A-Z es el mismo que su ASCII en mayúscula, así que no hace falta una tabla de teclas aparte.
fn shortcut_letter(trigger: &str) -> Option<char> {
    let (modifier, key) = trigger.split_once('+')?;
    if !modifier.trim().eq_ignore_ascii_case("alt") {
        return None;
    }
    let mut chars = key.trim().chars();
    let letter = chars.next()?.to_ascii_uppercase();
    (chars.next().is_none() && letter.is_ascii_alphabetic()).then_some(letter)
}

/// El id del atajo que usa esa tecla, si es una de las de `SHORTCUTS`.
fn shortcut_id(vk: u32) -> Option<&'static str> {
    SHORTCUTS.into_iter().find_map(|(id, trigger, _)| {
        (shortcut_letter(trigger).map(|letter| letter as u32) == Some(vk)).then_some(id)
    })
}

/// Decide sin tocar Win32 qué hacer con una tecla, para poder probarlo en cualquier sistema.
fn decide(vk: u32, is_down: bool, alt: bool, state: &mut KeyboardState) -> Decision {
    let Some(id) = shortcut_id(vk) else {
        return Decision::pass();
    };
    if is_down {
        // Windows repite `WM_SYSKEYDOWN` mientras la tecla sigue apretada, y puede seguir
        // repitiendo como `WM_KEYDOWN` si Alt se soltó antes: una tecla ya apretada no es un
        // apretón nuevo, pero la repetición tampoco puede llegarle a la app con foco.
        if state.pressed.contains(&vk) {
            return Decision {
                line: None,
                swallow: true,
            };
        }
        if !alt {
            return Decision::pass();
        }
        state.pressed.insert(vk);
        return Decision {
            line: Some(format!("activated {id}")),
            swallow: true,
        };
    }
    // Soltar cuenta aunque Alt ya se haya soltado antes: si no, "mantener para hablar" dejaría
    // el micrófono abierto para siempre.
    if state.pressed.remove(&vk) {
        return Decision {
            line: Some(format!("deactivated {id}")),
            swallow: true,
        };
    }
    Decision::pass()
}

/// Lo que el callback del hook necesita: a quién mandarle las líneas y qué teclas apretó este
/// hook. El callback no puede capturar estado, así que vive en un `static`.
#[cfg(windows)]
struct HookState {
    lines: Sender<String>,
    /// Pedidos de tecla máscara para el hilo que la manda (ver `mask_alt`).
    masks: Sender<()>,
    keyboard: KeyboardState,
}

#[cfg(windows)]
static STATE: OnceLock<Mutex<HookState>> = OnceLock::new();

/// Instala el hook en un hilo propio con su bucle de mensajes: el callback de `WH_KEYBOARD_LL`
/// se entrega en el hilo que lo instaló, y ese hilo tiene que estar bombeando mensajes.
#[cfg(windows)]
pub fn start(lines: Sender<String>) {
    std::thread::spawn(move || run(lines));
}

#[cfg(windows)]
fn run(lines: Sender<String>) {
    // El hook se instala antes de guardar el estado: si falla, no queda un `Sender` vivo en el
    // `static` y el canal se cierra para que el bucle compartido avise que los atajos no están.
    let hook = match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), None, 0) } {
        Ok(hook) => hook,
        Err(error) => {
            let _ = lines.send(format!("failed {error}"));
            return;
        }
    };
    // `SendInput` no puede ir dentro del hook: lo inyectado vuelve a pasar por el hook, y si el
    // callback tarda más que `LowLevelHooksTimeout` Windows lo desengancha sin avisar.
    let (masks, wanted) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        for () in wanted {
            mask_alt();
        }
    });
    let state = HookState {
        lines: lines.clone(),
        masks,
        keyboard: KeyboardState::default(),
    };
    if STATE.set(Mutex::new(state)).is_err() {
        let _ = unsafe { UnhookWindowsHookEx(hook) };
        let _ = lines.send("failed el hook de teclado ya estaba instalado".to_string());
        return;
    }
    // La app dibuja los atajos sólo si sabe que están vinculados. Windows no tiene un diálogo
    // donde la persona los cambie: este hook toma exactamente las teclas de `SHORTCUTS`.
    for (id, trigger, _) in SHORTCUTS {
        if let Some(letter) = shortcut_letter(trigger) {
            let _ = lines.send(format!("bound {id} Alt+{letter}"));
        }
    }

    let mut message = MSG::default();
    // `GetMessageW` devuelve -1 si falla, y -1 también es "verdadero": sin esto el bucle gira.
    loop {
        let got = unsafe { GetMessageW(&mut message, None, 0, 0) };
        if got.0 == -1 || !got.as_bool() {
            break;
        }
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    let _ = unsafe { UnhookWindowsHookEx(hook) };
}

/// El callback de `WH_KEYBOARD_LL`. Devuelve 1 para tragarse las teclas de atajo (si no, la Z/X/C
/// llegaría a la app con foco) y delega todo lo demás al siguiente hook.
#[cfg(windows)]
unsafe extern "system" fn keyboard_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    unsafe fn next(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }
    if code < 0 {
        return next(code, wparam, lparam);
    }
    let message = wparam.0 as u32;
    let is_down = message == WM_KEYDOWN || message == WM_SYSKEYDOWN;
    let is_up = message == WM_KEYUP || message == WM_SYSKEYUP;
    if !is_down && !is_up {
        return next(code, wparam, lparam);
    }
    let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
    let decision = match STATE.get() {
        Some(state) => {
            let mut state = state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let decision = decide(
                info.vkCode,
                is_down,
                info.flags.contains(LLKHF_ALTDOWN),
                &mut state.keyboard,
            );
            if let Some(line) = &decision.line {
                let _ = state.lines.send(line.clone());
            }
            if decision.line.is_some() && is_down {
                let _ = state.masks.send(());
            }
            decision
        }
        // Sin estado no hay a quién avisar: dejar pasar la tecla es lo único honesto.
        None => Decision::pass(),
    };
    if decision.swallow {
        LRESULT(1)
    } else {
        next(code, wparam, lparam)
    }
}

/// Si la app con foco ve "Alt abajo, Alt arriba" sin nada entre medio (porque la letra se la
/// tragó el hook), lo toma como un toque de Alt y abre su barra de menús. Una tecla inventada en
/// el medio lo evita: es lo mismo que hace AutoHotkey con su "menu mask key".
#[cfg(windows)]
fn mask_alt() {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: MASK_KEY, dwFlags: flags, ..Default::default() } },
    };
    let inputs = [key(Default::default()), key(KEYEVENTF_KEYUP)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        eprintln!("[daimon] atajos: no se pudo enmascarar el Alt; la app con foco puede abrir su menú");
    }
}

#[cfg(test)]
mod tests {
    use super::{decide, shortcut_letter, Decision, KeyboardState};
    use crate::shortcuts::SHORTCUTS;

    const VK_Z: u32 = b'Z' as u32;
    const VK_Q: u32 = b'Q' as u32;

    fn press(vk: u32, alt: bool, state: &mut KeyboardState) -> Decision {
        decide(vk, true, alt, state)
    }

    fn release(vk: u32, alt: bool, state: &mut KeyboardState) -> Decision {
        decide(vk, false, alt, state)
    }

    fn activated(id: &str) -> Decision {
        Decision {
            line: Some(format!("activated {id}")),
            swallow: true,
        }
    }

    fn deactivated(id: &str) -> Decision {
        Decision {
            line: Some(format!("deactivated {id}")),
            swallow: true,
        }
    }

    /// La primera vez que se aprieta Alt+Z hay que avisar que empezó el atajo y tragarse la Z.
    #[test]
    fn the_first_press_with_alt_activates_the_shortcut_and_is_swallowed() {
        let mut state = KeyboardState::default();
        assert_eq!(press(VK_Z, true, &mut state), activated("talk"));
    }

    /// Windows repite `WM_SYSKEYDOWN` mientras la tecla sigue apretada: no es un apretón nuevo,
    /// pero la repetición tampoco puede llegarle a la app.
    #[test]
    fn a_repeated_press_of_a_held_shortcut_is_ignored_but_still_swallowed() {
        let mut state = KeyboardState::default();
        assert_eq!(press(VK_Z, true, &mut state), activated("talk"));
        assert_eq!(
            press(VK_Z, true, &mut state),
            Decision {
                line: None,
                swallow: true,
            }
        );
    }

    /// Soltar cuenta aunque Alt ya se haya soltado antes: si no, "mantener para hablar" dejaría
    /// el micrófono abierto.
    #[test]
    fn releasing_a_held_shortcut_without_alt_still_deactivates_it() {
        let mut state = KeyboardState::default();
        press(VK_Z, true, &mut state);
        assert_eq!(release(VK_Z, false, &mut state), deactivated("talk"));
        assert_eq!(release(VK_Z, false, &mut state), Decision::pass());
    }

    /// Una tecla que no es atajo sigue su camino normal y no ensucia el estado.
    #[test]
    fn a_key_that_is_not_a_shortcut_passes_through_untouched() {
        let mut state = KeyboardState::default();
        assert_eq!(press(VK_Q, true, &mut state), Decision::pass());
        assert_eq!(release(VK_Q, false, &mut state), Decision::pass());
        assert_eq!(state, KeyboardState::default());
    }

    /// Sin Alt no es atajo: la Z tiene que llegar a la app y no quedar apretada para siempre.
    #[test]
    fn a_shortcut_key_without_alt_is_not_a_shortcut() {
        let mut state = KeyboardState::default();
        assert_eq!(press(VK_Z, false, &mut state), Decision::pass());
        assert_eq!(release(VK_Z, true, &mut state), Decision::pass());
    }

    /// Las tres teclas salen de la tabla compartida, no de una copia que se pueda desincronizar.
    #[test]
    fn every_shortcut_in_the_shared_table_activates_its_own_id() {
        for (id, trigger, _) in SHORTCUTS {
            let letter = shortcut_letter(trigger).unwrap_or_else(|| panic!("{trigger}"));
            let mut state = KeyboardState::default();
            assert_eq!(
                press(letter as u32, true, &mut state).line.as_deref(),
                Some(format!("activated {id}").as_str())
            );
        }
    }
}
