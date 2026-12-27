// Guarda del reenvío `/v1` de Metro: el host de Daimon sólo le responde a quien
// está en esta máquina. Expo escucha en la red local por defecto, así que sin
// esta guarda cualquiera en la misma red llegaría a la API del host (incluido
// /v1/editor/terminal) sin ninguna clave.

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** Verdadero sólo si la dirección del socket es de loopback. */
function esLoopback(direccion) {
  return typeof direccion === "string" && LOOPBACK.has(direccion);
}

const NOMBRES_LOCALES = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Un túnel (ngrok, cloudflared, `expo start --tunnel`) conecta desde loopback, así que
// el socket no lo distingue. Estas cabeceras son las que agregan los túneles habituales.
const CABECERAS_DE_REENVIO = new Set([
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "cf-connecting-ip",
  "cf-ray",
  "true-client-ip",
]);

/** Verdadero si el `host` es de esta máquina: localhost, 127.0.0.1, [::1] o *.localhost, con o sin puerto. */
function hostEsLocal(host) {
  if (typeof host !== "string") return false;
  const coincide = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(host.trim().toLowerCase());
  if (!coincide) return false;
  const nombre = coincide[1];
  return NOMBRES_LOCALES.has(nombre) || (nombre.endsWith(".localhost") && nombre.length > ".localhost".length);
}

/** Verdadero si alguna cabecera dice que el pedido vino reenviado por un túnel o un proxy. */
function tieneReenvio(cabeceras) {
  return Object.keys(cabeceras).some((nombre) => {
    const minuscula = nombre.toLowerCase();
    return CABECERAS_DE_REENVIO.has(minuscula) || minuscula.startsWith("ngrok-");
  });
}

/**
 * Verdadero sólo si el pedido sale de esta máquina y no pasó por ningún reenvío: el socket
 * es de loopback, el `host` es de esta máquina y no hay cabeceras de túnel o proxy.
 * Hace falta el `host`: sin él (o con uno ajeno, como en un ataque por DNS rebinding) es false.
 */
function esPedidoLocal(req) {
  const cabeceras = req?.headers ?? {};
  return (
    esLoopback(req?.socket?.remoteAddress) &&
    hostEsLocal(cabeceras.host) &&
    !tieneReenvio(cabeceras)
  );
}

/** Verdadero si la ruta cae en la API del host: `/v1`, `/v1/...` o `/v1?...`. */
function esRutaDelHost(url) {
  return typeof url === "string" && /^\/v1(\/|\?|$)/.test(url);
}

module.exports = { esLoopback, esPedidoLocal, esRutaDelHost };
