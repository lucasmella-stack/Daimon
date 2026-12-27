/**
 * La ayuda de Daimon: qué elemento señalaste con el clic y qué se le pregunta al
 * modelo sobre él. Puro sobre el DOM que recibe: no escucha nada ni pide nada.
 */

// La forma y la pregunta viven en el core: el teléfono pregunta igual.
export { helpQuestion, type HelpTarget } from "@daimon/core";
import type { HelpTarget } from "@daimon/core";

const INTERACTIVE =
  'button, a[href], input, textarea, select, summary, [role="button"], [role="tab"], [role="switch"], ' +
  '[role="checkbox"], [role="radio"], [role="menuitem"], [role="link"], li, [data-help]';

const MAX_LABEL = 80;
const MAX_TEXT = 160;

const clean = (text: string | null | undefined, max: number) =>
  (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** El texto de un elemento sin lo que esté marcado como privado adentro. */
function publicText(el: Element | null | undefined): string {
  if (!el) return "";
  if (!el.querySelector("[data-private]")) return el.textContent ?? "";
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll("[data-private]").forEach((node) => node.remove());
  return copy.textContent ?? "";
}

function kindOf(el: Element): string {
  const role = el.getAttribute("role");
  const tag = el.tagName.toLowerCase();
  if (role === "tab") return "pestaña";
  if (role === "switch") return "interruptor";
  if (role === "checkbox" || (tag === "input" && (el as HTMLInputElement).type === "checkbox")) return "casilla";
  if (role === "radio" || (tag === "input" && (el as HTMLInputElement).type === "radio")) return "opción";
  if (role === "menuitem") return "opción de menú";
  if (tag === "button" || role === "button") return "botón";
  if (tag === "a" || role === "link") return "enlace";
  if (tag === "input" || tag === "textarea") return "campo de texto";
  if (tag === "select") return "selector";
  if (tag === "summary") return "sección desplegable";
  if (tag === "li") return "elemento de una lista";
  return "texto";
}

/** El texto de la fila donde está, con los vecinos separados ("Kernel · Agentes"), no pegados. */
function rowText(parent: Element | null): string {
  if (!parent) return "";
  const parts = Array.from(parent.children, (child) =>
    clean(child.matches("[data-private]") ? "" : publicText(child), MAX_LABEL),
  ).filter(Boolean);
  return (parts.length > 0 ? parts.join(" · ") : clean(publicText(parent), MAX_TEXT)).slice(0, MAX_TEXT);
}

/** El elemento que se explica y se resalta: el control que contiene al clic, o el clic mismo. */
export function helpElement(el: Element): Element | null {
  if (el.closest("[data-help-ui]")) return null;
  return el.closest(INTERACTIVE) ?? el;
}

/** Lo que señalaste, o `null` si ahí no hay nada que explicar (o es la propia ayuda). */
export function helpTarget(el: Element): HelpTarget | null {
  const target = helpElement(el);
  if (!target) return null;
  // De algo privado se dice qué es, no qué dice: la pregunta viaja al modelo del chat.
  // Su etiqueta de interfaz (aria-label, título) es de la app, no de la persona: ésa sí.
  if (target.closest("[data-private]")) {
    const name =
      clean(target.getAttribute("aria-label"), MAX_LABEL) ||
      clean(target.getAttribute("title"), MAX_LABEL) ||
      "algo con datos privados";
    return { label: name, kind: kindOf(target), region: "", text: "" };
  }
  const label =
    clean(target.getAttribute("aria-label"), MAX_LABEL) ||
    clean(target.getAttribute("title"), MAX_LABEL) ||
    clean(target.getAttribute("placeholder"), MAX_LABEL) ||
    clean(publicText(target), MAX_LABEL);
  if (!label) return null;
  const region = clean(target.parentElement?.closest("[aria-label]")?.getAttribute("aria-label"), MAX_LABEL);
  const row = rowText(target.parentElement);
  return { label, kind: kindOf(target), region, text: row === label ? "" : row };
}

/** La pregunta para el modelo: qué es, dónde está y en qué sección, con respuesta corta. */
