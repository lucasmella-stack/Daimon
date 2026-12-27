/**
 * Lo que la fila del escritorio le pide al visor (noVNC), como código para correr adentro de su página.
 * Se usan sus propios controles, así el teclado y el zoom siguen siendo los de noVNC.
 */

/** De muestra o con nuestra fila, la barra propia de noVNC sobra. */
export const HIDE_BAR = "document.getElementById('noVNC_control_bar_anchor')?.style.setProperty('display', 'none'); true;";

/** Escribe un texto donde está el cursor: el campo de noVNC manda lo que se le agrega. */
export function typeText(text: string): string {
  return `(() => {
    const field = document.getElementById("noVNC_keyboardinput");
    if (!field) return;
    field.value += ${JSON.stringify(text)};
    field.dispatchEvent(new Event("input"));
  })(); true;`;
}

export type ScreenKey = "Enter" | "Tab" | "Backspace";

/** Una tecla que no es texto. */
export function pressKey(key: ScreenKey): string {
  return `(() => {
    const target = document.querySelector("#noVNC_container canvas");
    for (const type of ["keydown", "keyup"]) {
      target?.dispatchEvent(new KeyboardEvent(type, { key: "${key}", code: "${key}", bubbles: true, cancelable: true }));
    }
  })(); true;`;
}

/** A tamaño real, moviéndose con el dedo (un toque sigue siendo un clic), o entera en la pantalla. */
export function zoom(near: boolean): string {
  return `(() => {
    const mode = document.getElementById("noVNC_setting_resize");
    if (!mode) return;
    mode.value = "${near ? "off" : "scale"}";
    mode.dispatchEvent(new Event("change"));
    const drag = document.getElementById("noVNC_view_drag_button");
    if (drag && drag.classList.contains("noVNC_selected") !== ${near}) drag.click();
  })(); true;`;
}
