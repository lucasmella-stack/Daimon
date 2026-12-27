/** Lo que el Observador no tiene que leerse a sí mismo: su globo y el de la ayuda. */
const OWN_UI = "[data-observer-ui], [data-help-ui]";
/** Lo que está marcado como privado (una respuesta armada con datos privados, la ficha) no se lee nunca. */
const PRIVATE_UI = "[data-private]";
/** Cuánto texto de pantalla se manda al host (que lo vuelve a recortar antes del modelo). */
const MAX_SCREEN = 6000;
const MAX_FOCUS = 400;

/**
 * Lo que la persona tiene delante, como texto: el contenido visible de la app
 * sin la barra lateral ni los globos de Daimon. Es genérico a propósito: sirve
 * para cualquier sección sin que cada una tenga que avisar qué muestra.
 */
export function screenText(root: ParentNode = document): string {
  const main = root.querySelector("main") ?? (root as Document).body ?? null;
  if (!main) return "";
  const copy = main.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(`${OWN_UI}, ${PRIVATE_UI}, script, style, [aria-hidden="true"]`).forEach((node) => node.remove());
  // `textContent` y no `innerText`: el clon no está en el documento, y así el
  // resultado no depende del layout. Se compactan los blancos que eso deja.
  return (copy.textContent ?? "").replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim().slice(0, MAX_SCREEN);
}

/** Lo seleccionado, o el campo con foco y lo que tiene escrito: dónde está la atención. */
export function focusText(doc: Document = document): string | null {
  const selection = doc.getSelection?.();
  const selected = selection?.toString().trim();
  if (selected) {
    // Lo seleccionado que toca algo privado no se lee, aunque empiece o termine afuera.
    // `intersectsNode` y no `containsNode(…, true)`: jsdom resuelve el segundo como "empieza antes", y eso marca como
    // privado lo que viene después de la selección. El primero es la intersección del spec, igual en jsdom y en el navegador.
    const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, i) => selection?.getRangeAt(i));
    const touchesPrivate = Array.from(doc.querySelectorAll(PRIVATE_UI)).some((node) =>
      ranges.some((range) => range?.intersectsNode(node)),
    );
    if (touchesPrivate) return null;
    return selected.slice(0, MAX_FOCUS);
  }
  const active = doc.activeElement;
  if (!(active instanceof HTMLElement) || active === doc.body || active.closest(OWN_UI) || active.closest(PRIVATE_UI)) return null;
  const label = active.getAttribute("aria-label") ?? active.getAttribute("placeholder") ?? "";
  const value = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.value : (active.textContent ?? "");
  // Una contraseña o una API key en un campo no es contexto: es un secreto.
  if (active instanceof HTMLInputElement && active.type === "password") return label || null;
  const text = [label, value.trim()].filter(Boolean).join(": ");
  return text ? text.slice(0, MAX_FOCUS) : null;
}
