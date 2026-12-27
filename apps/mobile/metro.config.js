// Metro para la app móvil. Sobre la configuración de Expo agrega una sola cosa:
// en desarrollo, lo que la app pide a `/v1/...` se reenvía al host de Daimon de
// esta máquina. Así la vista web habla con el host por el mismo origen —igual
// que hace Vite para el shell— sin abrirle al host un origen nuevo.
//
// Con `DAIMON_APPROVAL_FROM_FILE=1` (sólo desarrollo, nunca por defecto) el
// reenvío además pone la cabecera `x-daimon-approval` en el aprobar de un correo
// propuesto, leyendo la clave del archivo de la configuración de Daimon. Ver el
// README: con esto prendido, cualquier proceso local que llegue a Metro puede aprobar.
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { esPedidoLocal, esRutaDelHost } = require("./metro-guard.js");

const config = getDefaultConfig(__dirname);
const HOST = new URL(process.env.DAIMON_HOST_PROXY || "http://127.0.0.1:8180");

const APPROVE_FROM_FILE = process.env.DAIMON_APPROVAL_FROM_FILE === "1";
const APPROVE_PATH = /^\/v1\/bots\/[^/]+\/proposals\/[^/]+\/approve$/;
const APPROVAL_HEADER = "x-daimon-approval";
const KEY_FORMAT = /^[0-9a-f]{64}$/;

/**
 * La clave de aprobación, leída del mismo archivo que el host (`approval.key` junto a `host.json`,
 * en `APPDATA` o `~/.config/daimon`). Se lee en cada pedido, como hace el host. Nunca se loguea.
 * Si no está o no es válida, devuelve "" y el pedido sale sin cabecera (el host lo rechaza con 403).
 */
function approvalKey() {
  const base = process.env.APPDATA || path.join(os.homedir(), ".config");
  try {
    const key = fs.readFileSync(path.join(base, "daimon", "approval.key"), "utf8").trim();
    return KEY_FORMAT.test(key) ? key : "";
  } catch {
    return "";
  }
}

function proxyToHost(req, res) {
  const headers = { ...req.headers, host: HOST.host };
  // Sin `Origin`: para el host es un cliente local, no una página desconocida.
  delete headers.origin;
  delete headers.referer;
  if (APPROVE_FROM_FILE && req.method === "POST" && APPROVE_PATH.test((req.url ?? "").split("?")[0])) {
    // Lo que mande la app se descarta: la cabecera la pone sólo este reenvío.
    delete headers[APPROVAL_HEADER];
    const key = approvalKey();
    if (key) headers[APPROVAL_HEADER] = key;
  }
  const upstream = http.request(
    { hostname: HOST.hostname, port: HOST.port, path: req.url, method: req.method, headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      // Sin acumular: un turno llega como SSE y tiene que verse a medida que sale.
      answer.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ detail: `No pude hablar con el host de Daimon: ${error.message}` }));
  });
  req.pipe(upstream);
}

config.server = {
  ...config.server,
  enhanceMiddleware: (middleware) => (req, res, next) => {
    if (esRutaDelHost(req.url)) {
      // Primero que nada: la API del host no sale a la red local ni a un túnel. Expo
      // escucha en la LAN por defecto; el `--localhost` de `pnpm --filter @daimon/mobile web`
      // lo cierra del todo, y esta guarda cubre el resto de los arranques. Un túnel
      // conecta desde loopback, así que también se mira el host y las cabeceras de reenvío.
      if (!esPedidoLocal(req)) {
        req.resume();
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ detail: "Solo se atiende desde esta máquina: el host no se abre a la red." }));
        return;
      }
      return proxyToHost(req, res);
    }
    return middleware(req, res, next);
  },
};

module.exports = config;
