// Pruebas de la guarda de Metro: el reenvío a /v1 sólo atiende pedidos de loopback.
// Correr con: node --test metro-guard.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { esLoopback, esPedidoLocal, esRutaDelHost } = require("./metro-guard.js");

/** Un pedido como lo ve Metro: dirección del socket, cabeceras y `host`. `host: null` = sin cabecera host. */
function pedido(opciones = {}) {
  const { remote = "127.0.0.1", cabeceras = {} } = opciones;
  const host = "host" in opciones ? opciones.host : "localhost:8081";
  const headers = { ...cabeceras };
  if (host !== null) headers.host = host;
  return { socket: { remoteAddress: remote }, headers };
}

test("acepta sólo las direcciones de loopback", () => {
  assert.equal(esLoopback("127.0.0.1"), true);
  assert.equal(esLoopback("::1"), true);
  assert.equal(esLoopback("::ffff:127.0.0.1"), true);
});

test("rechaza la red local y cualquier otra dirección", () => {
  assert.equal(esLoopback("192.168.0.20"), false);
  assert.equal(esLoopback("10.0.0.5"), false);
  assert.equal(esLoopback("::ffff:192.168.0.20"), false);
  assert.equal(esLoopback("0.0.0.0"), false);
  assert.equal(esLoopback(""), false);
  assert.equal(esLoopback(undefined), false);
});

test("reconoce las rutas del host, con o sin query", () => {
  assert.equal(esRutaDelHost("/v1/bots/x/threads"), true);
  assert.equal(esRutaDelHost("/v1?x=1"), true);
  assert.equal(esRutaDelHost("/v1"), true);
  assert.equal(esRutaDelHost("/index.bundle?platform=web"), false);
  assert.equal(esRutaDelHost("/v10/x"), false);
  assert.equal(esRutaDelHost(undefined), false);
});

test("esPedidoLocal: socket local y host de la máquina dan true", () => {
  assert.equal(esPedidoLocal(pedido({ host: "localhost:8081" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "127.0.0.1:8081" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "[::1]:8081" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "localhost" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "app.localhost:8081" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "LOCALHOST:8081" })), true);
  assert.equal(esPedidoLocal(pedido({ host: "[::1]" })), true);
  assert.equal(esPedidoLocal(pedido({ remote: "::ffff:127.0.0.1", host: "localhost:8081" })), true);
});

test("esPedidoLocal: un túnel con host ajeno da false aunque el socket sea local", () => {
  assert.equal(esPedidoLocal(pedido({ host: "abc123.ngrok-free.app" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "exp.direct:443" })), false);
});

test("esPedidoLocal: cualquier cabecera de reenvío da false", () => {
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "x-forwarded-for": "203.0.113.7" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { forwarded: "for=203.0.113.7" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "x-forwarded-host": "abc.ngrok-free.app" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "x-forwarded-proto": "https" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "x-real-ip": "203.0.113.7" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "cf-connecting-ip": "203.0.113.7" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "cf-ray": "8a1b2c3d" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "true-client-ip": "203.0.113.7" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "ngrok-skip-browser-warning": "1" } })), false);
  assert.equal(esPedidoLocal(pedido({ cabeceras: { "ngrok-trace-id": "x" } })), false);
});

test("esPedidoLocal: socket de la red local da false aunque el host sea local", () => {
  assert.equal(esPedidoLocal(pedido({ remote: "192.168.0.20", host: "localhost:8081" })), false);
  assert.equal(esPedidoLocal(pedido({ remote: "::ffff:192.168.0.20", host: "127.0.0.1:8081" })), false);
});

test("esPedidoLocal: hosts que sólo se parecen a local dan false", () => {
  assert.equal(esPedidoLocal(pedido({ host: "localhost.evil.com" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "127.0.0.1.evil.com" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "evil.com:8081" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "localhost.evil.com:8081" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "evil-localhost" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "localhost:8081@evil.com" })), false);
  assert.equal(esPedidoLocal(pedido({ host: "localhost:abc" })), false);
  assert.equal(esPedidoLocal(pedido({ host: ".localhost" })), false);
});

test("esPedidoLocal: sin host da false", () => {
  assert.equal(esPedidoLocal(pedido({ host: null })), false);
  assert.equal(esPedidoLocal(pedido({ host: "" })), false);
});

test("esPedidoLocal: pedido incompleto da false", () => {
  assert.equal(esPedidoLocal({}), false);
  assert.equal(esPedidoLocal({ socket: {}, headers: { host: "localhost:8081" } }), false);
});
