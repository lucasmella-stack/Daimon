import { useEffect, useState } from "react";

/**
 * Si la ventana de la app está al frente (16/12): con ella al frente los avisos van a la campanita
 * de arriba; atrás o minimizada, a la pantallita de afuera. Lo da el foco de la ventana: tocar la
 * pantallita se lo lleva, y ahí la app sigue «atrás», que es lo que corresponde.
 */
export function useAppAlFrente(): boolean {
  const [alFrente, setAlFrente] = useState(() => document.hasFocus());
  useEffect(() => {
    const leer = () => setAlFrente(document.visibilityState !== "hidden" && document.hasFocus());
    const enfoco = () => setAlFrente(document.visibilityState !== "hidden");
    const desenfoco = () => setAlFrente(false);
    window.addEventListener("focus", enfoco);
    window.addEventListener("blur", desenfoco);
    document.addEventListener("visibilitychange", leer);
    return () => {
      window.removeEventListener("focus", enfoco);
      window.removeEventListener("blur", desenfoco);
      document.removeEventListener("visibilitychange", leer);
    };
  }, []);
  return alFrente;
}
