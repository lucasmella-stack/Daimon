import { Redirect } from "expo-router";

/** Una dirección que no existe vuelve al inicio: si no, expo-router muestra su pantalla negra en inglés. */
export default function NotFound() {
  return <Redirect href="/" />;
}
