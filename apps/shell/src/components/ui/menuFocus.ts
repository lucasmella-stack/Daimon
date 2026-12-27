/**
 * Lleva el foco a un menú dentro de `container` y le pasa la flecha, así la primera fila (con ↓) o
 * la última (con ↑) queda marcada sin una segunda pulsación. Para encadenar con `onLeave`.
 */
export function enterMenu(container: HTMLElement | null, key: "ArrowDown" | "ArrowUp") {
  const menu = container?.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) return;
  menu.focus();
  menu.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}
