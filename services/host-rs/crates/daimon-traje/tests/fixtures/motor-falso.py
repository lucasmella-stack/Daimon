#!/usr/bin/env python3
"""Motor falso para probar el medidor: habla /health y /v1/chat/completions como llama-server.

No carga ningún modelo: sólo verifica que el archivo de `--model` exista y responde con timings fijos.
"""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def main() -> None:
    args = sys.argv[1:]
    puerto = int(args[args.index("--port") + 1])
    modelo = args[args.index("--model") + 1]
    if not os.path.isfile(modelo):
        print(f"no existe el modelo: {modelo}", file=sys.stderr)
        sys.exit(1)

    class Manejador(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def _responder(self, cuerpo: bytes) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(cuerpo)))
            self.end_headers()
            self.wfile.write(cuerpo)

        def do_GET(self):
            self._responder(b'{"status":"ok"}')

        def do_POST(self):
            largo = int(self.headers.get("Content-Length", 0))
            self.rfile.read(largo)
            respuesta = {
                "choices": [{"message": {"role": "assistant", "content": "hola"}}],
                "timings": {"prompt_per_second": 310.5, "predicted_per_second": 24.0},
            }
            self._responder(json.dumps(respuesta).encode())

    ThreadingHTTPServer(("127.0.0.1", puerto), Manejador).serve_forever()


if __name__ == "__main__":
    main()
