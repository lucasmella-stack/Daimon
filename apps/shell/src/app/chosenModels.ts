/**
 * Los modelos del selector se eligen tildando en Cerebro → Modelos o pidiéndoselo a Daimon en la
 * Charla, el Editor o Work (16/12). Lo que cambia la lista avisa con este evento y quien la muestra
 * la vuelve a pedir: abrir el selector también avisa, así un pedido hecho en el chat ya se ve.
 */
const EVENT = "daimon:modelos-elegidos";

export function announceChosenModels(): void {
  window.dispatchEvent(new Event(EVENT));
}

export function onChosenModels(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
