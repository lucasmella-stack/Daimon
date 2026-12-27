"""La puerta única de Daimon-O: un solo modelo, `daimon-o`, que elige solo cuál de los cuatro contesta."""

from __future__ import annotations

import gzip
import json
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from daimon_host import daimon_o_puerta as puerta

# Lo que la gente le pide a un modelo de código, en castellano y en inglés, con y sin código pegado.
DE_CODIGO = [
    "Genera un codigo de una funcion python que sume dos numeros dados por el usuario",
    "Escribí una función que ordene una lista de mayor a menor",
    "write a function that reverses a string",
    "¿Cómo hago un bucle for en JavaScript?",
    "Me tira este error: TypeError: cannot read properties of undefined",
    'Traceback (most recent call last):\n  File "main.py", line 3, in <module>',
    "¿Por qué falla esto?\n```\nfor i in range(10) print(i)\n```",
    "def sumar(a, b):\n    return a + b\n\n¿está bien?",
    "Necesito una consulta SQL que traiga los usuarios activos",
    "Explicame qué hace git rebase",
    "Armame un Dockerfile para una app de Node.js",
    "refactorizá el archivo utils.ts para que no repita código",
    "How do I center a div with CSS?",
    "Hacé un script de bash que borre los logs viejos",
    "Tengo un bug en el login: el endpoint devuelve 500",
    "¿Qué diferencia hay entre una lista y una tupla en Python?",
    "convertí este JSON a YAML",
    "Necesito una regex que valide correos",
    "pip install me da error de permisos",
    "const total = items.map((i) => i.precio).reduce((a, b) => a + b, 0);",
    "Escribime los tests unitarios con pytest para esta clase",
    "¿Cómo se declara una variable en Kotlin?",
    "implementá el algoritmo de búsqueda binaria",
    "me da error el código que me pasaste",
    "¿Qué comando uso para listar los archivos ocultos?",
    "SELECT nombre FROM usuarios WHERE activo = 1 no me devuelve nada",
    '<div class="caja"><p>hola</p></div> no se ve centrado',
    "How do I write a parser in Rust?",
    "Explain what this does: std::vector<int> v; v.push_back(3);",
    "¿Cómo depuro un programa en C++?",
]

# Lo que es conversación aunque use palabras que también son de programar.
DE_CHARLA = [
    "Hola, ¿cómo estás?",
    "¿Quién es Elrond?",
    "Contame un chiste",
    "¿Cuál es la capital de Australia?",
    "Resumime la Revolución Francesa en tres frases",
    "Tengo que escribirle un correo a mi jefe para pedirle vacaciones",
    "¿Qué puedo cocinar con arroz y pollo?",
    "Explicame qué es la inflación",
    "Traducí al inglés: me gusta el café",
    "What's a good name for a dog?",
    "Tell me about the history of Rome",
    "How do I get rust off my bike?",
    "¿Cuánto es el 15 % de 240?",
    "Recomendame una película de ciencia ficción",
    "¿Qué clase de ejercicio me conviene para la espalda?",
    "Escribime un poema sobre el mar",
    "¿Cómo funciona una vacuna?",
    "¿Cuál es la función del hígado?",
    "¿Cuál es el código postal de Rosario?",
    "How should I react to bad news at work?",
    "Armame un programa de entrenamiento para correr 10 km",
    "¿Qué método de estudio me recomendás?",
    "Go to the store and buy milk: is that correct English?",
    "Necesito ideas para el cumpleaños de mi hermana",
    "¿Qué significa la palabra resiliencia?",
    "Me siento cansado últimamente, ¿qué puede ser?",
    "¿Qué diferencia hay entre un virus y una bacteria?",
    "Select a gift from this list for my mother: a book, a scarf or a plant",
    "Contame de qué trata El Señor de los Anillos",
    "¿A qué hora conviene regar las plantas?",
]


@pytest.mark.parametrize("texto", DE_CODIGO)
def test_lo_que_es_de_programar_va_al_de_codigo(texto):
    assert puerta.looks_like_code(texto)


@pytest.mark.parametrize("texto", DE_CHARLA)
def test_lo_que_es_conversacion_no_va_al_de_codigo(texto):
    assert not puerta.looks_like_code(texto)


def test_elige_por_el_ultimo_mensaje_de_la_persona():
    charla = [{"role": "system", "content": "Sos un experto en Python."}, {"role": "user", "content": "Hola"}]
    codigo = [
        {"role": "user", "content": "Hola"},
        {"role": "assistant", "content": "¡Hola!"},
        {"role": "user", "content": [{"type": "text", "text": "escribí una función que sume dos números"}]},
    ]

    assert puerta.pick(charla) == puerta.CHARLA
    assert puerta.pick(codigo) == puerta.CODE
    assert puerta.pick([]) == puerta.CHARLA


def test_si_venia_hablando_de_codigo_el_pedido_siguiente_sigue_con_el_de_codigo():
    """«Ahora con validación» no dice nada de programar: lo dice la respuesta anterior."""
    sigue = [
        {"role": "user", "content": "una función en python que sume"},
        {"role": "assistant", "content": "```python\ndef sumar(a, b):\n    return a + b\n```"},
        {"role": "user", "content": "ahora con validación"},
    ]
    cambia = [
        *sigue,
        {"role": "assistant", "content": "Listo, le agregué la validación."},
        {"role": "user", "content": "gracias. ¿quién es Elrond?"},
    ]

    assert puerta.pick(sigue) == puerta.CODE
    assert puerta.pick(cambia) == puerta.CHARLA


def _con_imagen(visto: str, pregunta: str) -> list[dict]:
    return [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": f"{puerta.IMAGE_HEADER}\n{visto}"},
                {"type": "text", "text": pregunta},
            ],
        }
    ]


def test_una_imagen_va_al_de_codigo_solo_si_muestra_codigo_o_un_error():
    """Medido el 7/12 con un gráfico de verdad: lo leído decía «llama.cpp», «código» y «archivo», y una
    pregunta de conversación se fue a Mellum. De la imagen cuentan el código y los errores, no las palabras."""
    grafico = (
        "La imagen muestra un gráfico de barras. La información se basa en un archivo llamado `llama.cpp`.\n\n"
        "Texto visible, copiado tal cual:\nVelocidad de escritura en una GTX 1650\nDaimon-0 • código\nMellum 2.1 • GPU + CPU"
    )
    terminal = (
        "Una terminal con un error.\n\nTexto visible, copiado tal cual:\n"
        "Traceback (most recent call last):\n  File \"main.py\", line 3\nKeyError: 'MAIL_VAULT_KEY'"
    )

    assert (
        puerta.pick(_con_imagen(grafico, "¿Qué velocidad tiene la conversación según este gráfico?")) == puerta.CHARLA
    )
    assert puerta.pick(_con_imagen(terminal, "¿qué pasa acá?")) == puerta.CODE
    assert puerta.pick(_con_imagen(grafico, "pasame estos datos a un JSON")) == puerta.CODE, (
        "lo que pide la persona sigue contando"
    )


def test_las_imagenes_pasan_a_ser_texto_y_la_misma_se_mira_una_sola_vez():
    vistas = []

    def mirar(url):
        vistas.append(url)
        return f"Una terminal con un error ({url[-1]})"

    mensajes = [
        {
            "role": "user",
            "content": [{"type": "image_url", "image_url": {"url": "data:a"}}, {"type": "text", "text": "¿qué dice?"}],
        },
        {"role": "assistant", "content": "Dice que falta una clave."},
        {
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": "data:a"}},
                {"type": "image_url", "image_url": {"url": "data:b"}},
                {"type": "text", "text": "¿y ésta?"},
            ],
        },
    ]

    sin = puerta.images_to_text(mensajes, mirar)

    assert vistas == ["data:a", "data:b"]
    assert "image_url" not in json.dumps(sin)
    assert sin[0]["content"][0] == {"type": "text", "text": "[Imagen adjunta]\nUna terminal con un error (a)"}
    assert sin[2]["content"][1]["text"].endswith("(b)")
    assert sin[1] == mensajes[1]
    assert mensajes[0]["content"][0]["type"] == "image_url", "no toca lo que le pasaron"


def test_una_imagen_que_no_se_pudo_mirar_lo_dice_en_vez_de_romper():
    def mirar(url):
        raise RuntimeError("visión caída")

    sin = puerta.images_to_text(
        [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:a"}}]}], mirar
    )

    assert sin[0]["content"][0]["text"] == puerta.CANT_SEE


# --- De punta a punta, con dos motores de mentira ------------------------------------------------


class _Motor:
    """Un llama-server de mentira: anota lo que le piden y contesta diciendo qué modelo fue."""

    def __init__(self, *, modelos: tuple[str, ...]):
        self.pedidos: list[dict] = []
        self.modelos = modelos
        motor = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):  # silencio en las pruebas
                pass

            def _json(self, body, status=200):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                motor.pedidos.append({"method": "GET", "path": self.path})
                if self.path == "/health":
                    return self._json({"status": "ok"})
                if self.path.startswith("/props"):
                    return self._json(
                        {
                            "model_alias": "daimon-charla",
                            "model_path": "/x/gemma.gguf",
                            "modalities": {"vision": False, "audio": False},
                            "default_generation_settings": {"n_ctx": 8192},
                        }
                    )
                if self.path == "/":
                    data = gzip.compress(b"<html>la pantalla</html>")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Encoding", "gzip")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return None
                return self._json({"error": "no existe"}, 404)

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                motor.pedidos.append({"method": "POST", "path": self.path, "body": body})
                model = body.get("model")
                if model not in motor.modelos:
                    return self._json({"error": {"message": f"model {model} not found"}}, 404)
                texto = {
                    "daimon-ocr": "KeyError: 'MAIL_VAULT_KEY' en vault.py:42",
                    "daimon-vista": "Una terminal con un error de Python.",
                }.get(model, f"soy {model}")
                if body.get("stream"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    for trozo in (texto[:4], texto[4:]):
                        chunk = {"model": model, "choices": [{"delta": {"content": trozo}}]}
                        self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                        self.wfile.flush()
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.close_connection = True
                    return None
                return self._json({"model": model, "choices": [{"message": {"role": "assistant", "content": texto}}]})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def chats(self) -> list[dict]:
        return [p["body"] for p in self.pedidos if p["method"] == "POST"]

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def armado():
    nucleo = _Motor(modelos=("daimon-charla", "daimon-ocr", "daimon-vista"))
    codigo = _Motor(modelos=("mellum2.1",))
    server = puerta.build_server(0, nucleo_url=nucleo.url, code_url=codigo.url)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}"
    yield url, nucleo, codigo
    server.shutdown()
    server.server_close()
    nucleo.close()
    codigo.close()


def _get(url):
    with urllib.request.urlopen(url, timeout=10) as response:
        return response.status, dict(response.headers), response.read()


def _chat(url, mensaje, *, model="daimon-o", stream=False, path="/v1/chat/completions"):
    content = mensaje if isinstance(mensaje, (str, list)) else mensaje
    body = {"messages": [{"role": "user", "content": content}], "stream": stream}
    if model is not None:
        body["model"] = model
    request = urllib.request.Request(
        url + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        raw = response.read().decode()
    return raw if stream else json.loads(raw)


def test_muestra_un_solo_modelo(armado):
    url, _, _ = armado

    for path in ("/v1/models", "/models"):
        status, _, body = _get(url + path)
        ids = [model["id"] for model in json.loads(body)["data"]]
        assert (status, ids) == (200, ["daimon-o"])


def test_se_presenta_como_un_modelo_que_ve_imagenes_no_como_un_enrutador(armado):
    """La pantalla web de llama.cpp lee `/props`: con un solo modelo no ofrece elegir, y con visión deja adjuntar."""
    url, _, _ = armado

    _, _, body = _get(url + "/props")
    props = json.loads(body)

    assert props["model_alias"] == "daimon-o"
    assert props["modalities"]["vision"] is True
    assert props.get("role") != "router"
    assert props["default_generation_settings"]["n_ctx"] == 8192


def test_la_conversacion_va_a_la_charla_y_el_codigo_a_mellum(armado):
    url, nucleo, codigo = armado

    charla = _chat(url, "¿Quién es Elrond?")
    programa = _chat(url, "Escribí una función en Python que sume dos números")

    assert charla["choices"][0]["message"]["content"] == "soy daimon-charla"
    assert programa["choices"][0]["message"]["content"] == "soy mellum2.1"
    assert [body["model"] for body in nucleo.chats()] == ["daimon-charla"]
    assert [body["model"] for body in codigo.chats()] == ["mellum2.1"]


def test_sin_nombre_de_modelo_o_con_uno_desconocido_tambien_elige_sola(armado):
    url, nucleo, codigo = armado

    assert _chat(url, "Hola", model=None)["model"] == "daimon-charla"
    assert _chat(url, "Hola", model="gpt-4o")["model"] == "daimon-charla"
    assert _chat(url, "arreglá este bug en main.py", path="/chat/completions")["model"] == "mellum2.1"


def test_quien_pide_un_modelo_por_su_nombre_lo_recibe(armado):
    """La misma puerta sirve a los cuatro: quien sabe cuál quiere no depende de la elección."""
    url, nucleo, codigo = armado

    assert _chat(url, "Hola", model="mellum2.1")["model"] == "mellum2.1"
    assert _chat(url, "una función en python", model="daimon-charla")["model"] == "daimon-charla"
    assert _chat(url, "leé esto", model="daimon-ocr")["model"] == "daimon-ocr"


def test_la_respuesta_llega_a_medida_que_se_escribe(armado):
    url, _, _ = armado

    crudo = _chat(url, "¿Quién es Elrond?", stream=True)

    trozos = [json.loads(line[6:]) for line in crudo.splitlines() if line.startswith("data: {")]
    assert "".join(t["choices"][0]["delta"]["content"] for t in trozos) == "soy daimon-charla"
    assert crudo.rstrip().endswith("data: [DONE]")


def test_una_imagen_se_mira_con_los_dos_de_vision_y_contesta_el_que_corresponde(armado):
    url, nucleo, codigo = armado
    imagen = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}

    respuesta = _chat(url, [imagen, {"type": "text", "text": "¿qué pasa acá?"}])

    assert respuesta["model"] == "mellum2.1"
    assert sorted(body["model"] for body in nucleo.chats()) == ["daimon-ocr", "daimon-vista"]
    final = codigo.chats()[-1]
    texto = json.dumps(final, ensure_ascii=False)
    assert "image_url" not in texto
    assert "KeyError: 'MAIL_VAULT_KEY' en vault.py:42" in texto
    assert "Una terminal con un error de Python." in texto


def test_si_el_de_codigo_esta_apagado_contesta_la_charla(armado):
    url, nucleo, codigo = armado
    codigo.close()

    respuesta = _chat(url, "Escribí una función en Python que sume dos números")

    assert respuesta["model"] == "daimon-charla"


def test_lo_demas_pasa_tal_cual_al_nucleo(armado):
    """La pantalla web viene comprimida: tiene que llegar con sus mismos bytes y encabezados."""
    url, nucleo, _ = armado
    request = urllib.request.Request(url + "/", headers={"Accept-Encoding": "gzip"})

    with urllib.request.urlopen(request, timeout=10) as response:
        assert response.headers["Content-Encoding"] == "gzip"
        assert gzip.decompress(response.read()) == b"<html>la pantalla</html>"
    assert _get(url + "/health")[0] == 200
    with pytest.raises(urllib.error.HTTPError) as error:
        _get(url + "/no-existe")
    assert error.value.code == 404


def test_con_el_nucleo_apagado_avisa_en_vez_de_colgarse(armado):
    url, nucleo, codigo = armado
    nucleo.close()

    with pytest.raises(urllib.error.HTTPError) as error:
        _chat(url, "Hola")

    assert error.value.code == 502
    assert "núcleo" in json.loads(error.value.read())["error"]["message"]
