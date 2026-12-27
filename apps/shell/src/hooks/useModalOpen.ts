import { useEffect, useState } from 'react';

const anyModal = () => document.querySelector('[aria-modal="true"]') !== null;

/**
 * Si hay un diálogo abierto en la app. La webview del Navegador se dibuja encima de la página: con
 * uno abierto tiene que esconderse o lo tapa. Todos los diálogos cuelgan directo de `body`.
 */
export function useModalOpen(): boolean {
  const [open, setOpen] = useState(anyModal);
  useEffect(() => {
    const check = () => setOpen(anyModal());
    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true });
    check();
    return () => observer.disconnect();
  }, []);
  return open;
}
