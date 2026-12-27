"""Contrato JSON Schema que se le publica al modelo.

Separado de la implementación a propósito: cambiar una descripción no puede
obligar a tocar el código que ejecuta (misma división que
`daimon_core/tools_schema.py`).
"""

from __future__ import annotations

from typing import Any

from ..bots.appearance import EYE_STYLE_IDS, SHELL_COLOR_IDS
from ..bots.mail_tools import ACCIONES_CORREO

_SCHEMAS: dict[str, dict[str, Any]] = {
    "file_read": {
        "description": (
            "Lee un archivo del workspace. Leé antes de editar. Un archivo largo viene por tramos de líneas "
            "enteras y dice con qué start_line seguir."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Ruta relativa al workspace."},
                "start_line": {"type": "integer", "description": "Primera línea a leer (desde 1). Opcional."},
                "end_line": {"type": "integer", "description": "Última línea a leer. Opcional."},
            },
            "required": ["path"],
        },
    },
    "file_write": {
        "description": (
            "Crea o sobrescribe un archivo con el contenido completo. Para cambios puntuales usá file_edit. "
            "Si el archivo ya existe, `content` tiene que conservar lo que había."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "content": {"type": "string"},
                "borrar": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "Sólo si la tarea pide borrar o renombrar: los nombres de las funciones o clases "
                        "que este cambio saca a propósito. Sin esto, un cambio que las borra se rechaza."
                    ),
                },
            },
            "required": ["path", "content"],
        },
    },
    "file_edit": {
        "description": (
            "Reemplaza `old` por `new` una sola vez en un archivo. Tolera diferencias de sangría y "
            "de espacios al final; falla si `old` no aparece (y te muestra lo más parecido) o si "
            "aparece más de una vez: incluí contexto suficiente para que sea único. Para AGREGAR "
            "código, `new` lleva el texto de `old` más lo nuevo; con `old` vacío, `new` se agrega al "
            "final del archivo."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "path": {"type": "string"},
                "old": {"type": "string"},
                "new": {"type": "string"},
                "borrar": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "Sólo si la tarea pide borrar o renombrar: los nombres de las funciones o clases "
                        "que este cambio saca a propósito. Sin esto, un cambio que las borra se rechaza."
                    ),
                },
            },
            "required": ["path", "old", "new"],
        },
    },
    "traje": {
        "description": (
            "Mira y arregla los motores locales de Daimon (charla, código, capturas, imágenes). "
            "accion=estado cuenta qué modelo corre cada papel, a qué velocidad, qué hizo el vigía y si "
            "en esta máquina conviene la nube. accion=reiniciar levanta de nuevo el motor de un papel; "
            "accion=recalibrar lo vuelve a medir y elige las perillas (tarda minutos). Las dos cortan el "
            "motor un rato. Usala cuando algo de Daimon anda lento, se cae o la persona pregunta por la PC."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "accion": {"type": "string", "enum": ["estado", "reiniciar", "recalibrar"]},
                "papel": {
                    "type": "string",
                    "enum": ["charla", "codigo", "capturas", "imagenes"],
                    "description": "Sólo para reiniciar o recalibrar.",
                },
            },
            "required": ["accion"],
        },
    },
    "elegir_modelos": {
        "description": (
            "Elige qué modelos de una API conectada aparecen en el selector de Daimon (lo mismo que "
            "tildarlos en Cerebro → Modelos). conexion es el nombre de la API (por ejemplo aimlapi, "
            "OpenRouter, DeepSeek); vacío = la nube activa. agregar y quitar son nombres como los dice la "
            "persona («muse ember», «qwen 3.8 flash»). Sin agregar ni quitar, cuenta cuántos ofrece y cuáles "
            "están tildados. dejar_solo reemplaza la lista entera («dejá sólo X»): quedan ésos y ningún otro. "
            "Si un nombre es ambiguo devuelve los candidatos: preguntale a la persona cuál."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "conexion": {"type": "string"},
                "agregar": {"type": "array", "items": {"type": "string"}},
                "quitar": {"type": "array", "items": {"type": "string"}},
                "dejar_solo": {"type": "array", "items": {"type": "string"}},
            },
            "required": [],
        },
    },
    "conectar_proveedor": {
        "description": (
            "Conecta a Daimon una API de modelos compatible con OpenAI (AI/ML API, OpenRouter, DeepSeek, "
            "OpenAI, Together, Groq, Mistral u otra con su base_url). Daimon lee la clave del archivo, la "
            "prueba contra /models y recién ahí guarda la conexión. Vos nunca ves ni escribís la clave: "
            "pasá sólo la ruta del archivo. Usala en vez de instalar CLIs o editar configuraciones a mano."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "api": {"type": "string", "description": "Nombre de la API, p. ej. aimlapi, openrouter, deepseek."},
                "archivo_clave": {
                    "type": "string",
                    "description": "Ruta del archivo con la clave (dentro del workspace).",
                },
                "base_url": {
                    "type": "string",
                    "description": "URL base compatible con OpenAI si la API no es conocida, p. ej. https://api.ejemplo.com/v1.",
                },
                "nombre": {"type": "string", "description": "Cómo se va a ver en Daimon (opcional)."},
                "modelo": {
                    "type": "string",
                    "description": "Modelo por defecto (opcional; si no, el primero del catálogo).",
                },
            },
            "required": ["api", "archivo_clave"],
        },
    },
    "list_dir": {
        "description": "Lista un directorio del workspace.",
        "parameters": {
            "type": "object",
            "properties": {"path": {"type": "string", "default": "."}},
        },
    },
    "grep_search": {
        "description": "Busca una expresión regular en el workspace. Devuelve ruta:línea:texto.",
        "parameters": {
            "type": "object",
            "properties": {
                "pattern": {"type": "string"},
                "path": {"type": "string", "default": "."},
                "max_matches": {"type": "integer", "default": 50, "minimum": 1, "maximum": 200},
            },
            "required": ["pattern"],
        },
    },
    "run_command": {
        "description": (
            "Corre un comando de la allowlist (tests, build, git de lectura), desde la raíz del workspace "
            "o desde la carpeta que diga `cwd` (en un monorepo, la de un subproyecto). Sin shell: no se "
            "puede encadenar ni redirigir."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "command": {"type": "string"},
                "cwd": {
                    "type": "string",
                    "description": "Carpeta del workspace desde donde correrlo (relativa). Opcional.",
                },
            },
            "required": ["command"],
        },
    },
    # --- Bots (`bots/tools.py`). Los nombres de los argumentos están en castellano
    # porque es el idioma en que la persona le habla al modelo.
    "crear_bot": {
        "description": (
            "Prepara la ficha de un bot nuevo para que la persona la confirme. No lo crea: "
            "el bot existe recién cuando confirma la ficha en pantalla. Usala cuando te pidan "
            "un bot, un agente o un asistente para una tarea."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "nombre": {"type": "string", "description": "Nombre corto del bot, hasta 60 caracteres."},
                "mision": {
                    "type": "string",
                    "description": (
                        "Qué hace el bot y cómo, escrito como instrucciones para él: un primer renglón con qué hace "
                        "y después una instrucción por renglón, empezada con «- »."
                    ),
                },
                "personalidad": {"type": "string", "description": "Su tono, en una frase. Opcional."},
            },
            "required": ["nombre", "mision"],
        },
    },
    "editar_bot": {
        "description": (
            "Cambia algo de vos mismo: tu nombre, tu misión, tu personalidad, tus ojos o el color "
            "de tu carcasa. Pasá sólo lo que cambia. Usala cuando la persona te pida que te cambies algo."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "nombre": {"type": "string"},
                "mision": {"type": "string"},
                "personalidad": {"type": "string"},
                "ojos": {"type": "string", "enum": list(EYE_STYLE_IDS)},
                "carcasa": {"type": "string", "enum": list(SHELL_COLOR_IDS)},
            },
        },
    },
    "programar": {
        "description": (
            "Programá algo para hacer más tarde o seguido. 'recordatorio': un texto fijo que le vas a decir "
            "a la persona a esa hora (sin pensar). 'tarea': algo que vas a hacer vos a esa hora (pensar, "
            "averiguar) para después contárselo; si a esa hora no hay nada que contar, no digas nada. "
            "El horario va en una de estas formas: 'en 20m', 'en 2h', 'en 1d', 'hoy 22:00', 'mañana 9:00', "
            "'pasado mañana 9:00', '2026-10-20 09:00' (para otro día, con la fecha de hoy que tenés), "
            "'cada 30m', 'cada 2h', 'cada 1d' (mínimo cada 5 minutos), 'cada lunes 9:00', "
            "'lunes a viernes 18:00', 'cada día 7:00' (a una hora fija) o cron de 5 campos "
            "('0 9 * * 1' = los lunes a las 9). La hora es la de la casa de la persona. Después repetile "
            "cuándo va a correr, con la hora que te devuelve esta herramienta."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "clase": {"type": "string", "enum": ["recordatorio", "tarea"]},
                "horario": {"type": "string"},
                "texto": {"type": "string", "description": "Qué recordar, o qué hacer a esa hora."},
            },
            "required": ["clase", "horario", "texto"],
        },
    },
    "ver_programadas": {
        "description": "Lista lo que tenés programado, con su id y cuándo corre la próxima vez.",
        "parameters": {"type": "object", "properties": {}},
    },
    "quitar_programada": {
        "description": "Quita una de tus programadas por su id (lo ves con ver_programadas).",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
    # --- La calculadora (`tools/calculator.py`): cuentas exactas, el modelo no las hace de cabeza.
    "calcular": {
        "description": (
            "Hace una cuenta exacta. Usala SIEMPRE que haya que calcular algo (sumas, porcentajes, "
            "precios, horas, divisiones), en vez de hacerla de cabeza. Acepta + - * / // % ** (o ^), "
            "paréntesis y sqrt, abs, round, min, max, log, ln, sin, cos, tan."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "expresion": {
                    "type": "string",
                    "description": "La cuenta, por ejemplo (17 - 9) - 3 o 2300 * 15 / 100.",
                }
            },
            "required": ["expresion"],
        },
    },
    # --- La charla vieja del propio bot (`bots/tools.py`): lo que no entra en el historial que ve.
    "historial_buscar": {
        "description": (
            "Busca en tu charla con la persona, también en lo viejo que ya no ves. Devuelve los mensajes que "
            "contienen el texto, con su número (#) y fecha. Para leer alrededor de uno, usá historial_leer."
        ),
        "parameters": {
            "type": "object",
            "properties": {"texto": {"type": "string", "description": "Palabra o frase a buscar."}},
            "required": ["texto"],
        },
    },
    "historial_leer": {
        "description": "Lee tu charla con la persona desde el mensaje número `desde` (el # de historial_buscar), hasta 20 mensajes.",
        "parameters": {
            "type": "object",
            "properties": {
                "desde": {"type": "integer", "description": "El número (#) del primer mensaje a leer."},
                "cantidad": {"type": "integer", "description": "Cuántos mensajes, de 1 a 20 (10 si no lo decís)."},
            },
            "required": ["desde"],
        },
    },
    # --- Correo del bot (`bots/mail_tools.py`). Sólo si el bot tiene una cuenta conectada.
    # Mandar correo sólo se propone: la persona aprueba en pantalla y recién ahí sale.
    "buscar_correo": {
        "description": 'Busca correos con la sintaxis de Gmail, en inglés: from:ana subject:"factura" is:unread newer_than:7d. Devuelve sus ids.',
        "parameters": {
            "type": "object",
            "properties": {
                "consulta": {"type": "string"},
                "limite": {"type": "integer", "minimum": 1, "maximum": 15},
                "pagina": {
                    "type": "string",
                    "description": "Token de la página siguiente, si la búsqueda dijo que hay más.",
                },
            },
            "required": ["consulta"],
        },
    },
    "leer_correo": {
        "description": "Lee un correo entero: remitente, asunto, cuerpo y adjuntos. El id sale de buscar_correo.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "Id del correo."}},
            "required": ["id"],
        },
    },
    "leer_hilo": {
        "description": "Lee todos los correos de un hilo. El id sale de buscar_correo.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string", "description": "Id del hilo."}},
            "required": ["id"],
        },
    },
    "leer_adjunto": {
        "description": "Lee un adjunto de texto de un correo. Otros tipos no se leen.",
        "parameters": {
            "type": "object",
            "properties": {
                "id_correo": {"type": "string"},
                "id_adjunto": {"type": "string"},
            },
            "required": ["id_correo", "id_adjunto"],
        },
    },
    "ver_etiquetas": {
        "description": "Lista las etiquetas de la cuenta, con su id.",
        "parameters": {"type": "object", "properties": {}},
    },
    "crear_etiqueta": {
        "description": "Crea una etiqueta nueva en la cuenta.",
        "parameters": {
            "type": "object",
            "properties": {"nombre": {"type": "string"}},
            "required": ["nombre"],
        },
    },
    "ordenar_correos": {
        "description": (
            "Archiva, marca o etiqueta correos. 'papelera' los manda a la papelera: Gmail la vacía sola a los "
            "30 días. 'etiquetar' usa agregar y quitar (ids de etiqueta)."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "ids": {"type": "array", "items": {"type": "string"}, "maxItems": 1000},
                "accion": {"type": "string", "enum": list(ACCIONES_CORREO)},
                "agregar": {"type": "array", "items": {"type": "string"}},
                "quitar": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["ids", "accion"],
        },
    },
    "proponer_envio": {
        "description": "Propone un correo. La persona lo ve y decide; no sale hasta que aprueba.",
        "parameters": {
            "type": "object",
            "properties": {
                "para": {"type": "string"},
                "asunto": {"type": "string"},
                "cuerpo": {"type": "string"},
                "copia": {"type": "array", "items": {"type": "string"}},
                "responder_a": {"type": "string", "description": "Id del correo al que respondés. Opcional."},
                "borrador": {
                    "type": "string",
                    "description": "Id de un borrador que ya dejaste: se propone tal como está, sin para, asunto ni cuerpo.",
                },
            },
            "required": [],
        },
    },
    "crear_borrador": {
        "description": "Deja un borrador en la cuenta. NO lo envía: la persona lo revisa y lo manda.",
        "parameters": {
            "type": "object",
            "properties": {
                "para": {"type": "string"},
                "asunto": {"type": "string"},
                "cuerpo": {"type": "string"},
                "copia": {"type": "array", "items": {"type": "string"}},
                "responder_a": {"type": "string", "description": "Id del correo al que respondés. Opcional."},
            },
            "required": ["para", "asunto", "cuerpo"],
        },
    },
    "editar_borrador": {
        "description": (
            "Cambia un borrador que ya dejaste. Tampoco lo envía. Lo que no mandás queda como estaba. "
            "Un borrador con adjuntos o en HTML no se puede editar: hay que hacerlo en Gmail."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "Id del borrador."},
                "para": {"type": "string", "description": "Destinatario. Si no lo mandás, queda el actual."},
                "asunto": {"type": "string", "description": "Si no lo mandás, queda el actual."},
                "cuerpo": {"type": "string", "description": "Si no lo mandás, queda el actual."},
                "copia": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Si no lo mandás, queda la actual.",
                },
                "responder_a": {
                    "type": "string",
                    "description": "Id del correo al que respondés. Si no lo mandás, sigue en su hilo.",
                },
            },
            "required": ["id"],
        },
    },
    "ver_borradores": {
        "description": "Lista los borradores de la cuenta, con su id.",
        "parameters": {
            "type": "object",
            "properties": {"limite": {"type": "integer", "minimum": 1, "maximum": 15}},
        },
    },
    "ver_filtros": {
        "description": "Lista los filtros de la cuenta, con su id.",
        "parameters": {"type": "object", "properties": {}},
    },
    "crear_filtro": {
        "description": "Filtro que etiqueta o archiva correos nuevos. Nunca reenvía.",
        "parameters": {
            "type": "object",
            "properties": {
                "criterios": {
                    "type": "object",
                    "description": 'Al menos uno de: from, to, subject, query. Ej.: {"from": "banco@x.com"}.',
                },
                "agregar": {"type": "array", "items": {"type": "string"}},
                "quitar": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["criterios"],
        },
    },
    "estado_servidores": {
        "description": "Resumen del estado de los servidores y proyectos en D-Control: caídos, degradados y fuentes con error.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
    "ver_proyecto": {
        "description": "Estado detallado de un proyecto de D-Control, por su slug.",
        "parameters": {
            "type": "object",
            "properties": {"slug": {"type": "string", "description": "El slug del proyecto."}},
            "required": ["slug"],
        },
    },
    "ver_incidentes": {
        "description": 'Incidentes de D-Control: por defecto los abiertos; con estado "todos" suma los resueltos de la última semana.',
        "parameters": {
            "type": "object",
            "properties": {"estado": {"type": "string", "enum": ["abiertos", "todos"]}},
            "required": [],
        },
    },
    "proponer_accion": {
        "description": (
            "Propone una acción sobre un servidor (por ejemplo reiniciar_contenedor, relanzar_pipeline, "
            "limpiar_build_cache, redesplegar). No ejecuta nada: queda pendiente y una persona la aprueba en D-Control."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "description": "El nombre de la acción."},
                "args": {"type": "object", "description": "Los argumentos de esa acción."},
            },
            "required": ["action", "args"],
        },
    },
    "borrar_filtro": {
        "description": "Borra un filtro por su id.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
    # --- La computadora del bot (`bots/computer_tools.py`). Sólo si el bot tiene una creada.
    "pantalla_ver": {
        "description": (
            "Saca una captura de la pantalla de tu computadora (1280×800). La ves en el mensaje siguiente. "
            "Mirala antes de hacer clic y después de cada acción para ver qué pasó."
        ),
        "parameters": {"type": "object", "properties": {}},
    },
    "pantalla_clic": {
        "description": "Hace clic en tu computadora, en píxeles de la última captura (x de 0 a 1279, y de 0 a 799).",
        "parameters": {
            "type": "object",
            "properties": {
                "x": {"type": "integer", "description": "Columna, de 0 (izquierda) a 1279."},
                "y": {"type": "integer", "description": "Fila, de 0 (arriba) a 799."},
                "boton": {
                    "type": "string",
                    "enum": ["izquierdo", "derecho"],
                    "description": "Izquierdo si no lo decís.",
                },
                "doble": {"type": "boolean", "description": "Doble clic (sólo con el izquierdo)."},
            },
            "required": ["x", "y"],
        },
    },
    "pantalla_escribir": {
        "description": "Escribe texto donde está el cursor de tu computadora (hacé clic en el campo antes). No escribe Enter: para eso, pantalla_teclas.",
        "parameters": {
            "type": "object",
            "properties": {
                "texto": {"type": "string", "description": "Lo que hay que escribir, hasta 2000 caracteres."}
            },
            "required": ["texto"],
        },
    },
    "pantalla_teclas": {
        "description": "Aprieta teclas o atajos en tu computadora: 'Return', 'Tab', 'Escape', 'BackSpace', 'ctrl+l', 'alt+Tab', 'ctrl+alt+t' (abre una terminal).",
        "parameters": {
            "type": "object",
            "properties": {"teclas": {"type": "string", "description": "La tecla o el atajo, con + entre teclas."}},
            "required": ["teclas"],
        },
    },
    "pantalla_desplazar": {
        "description": "Mueve la rueda del mouse donde está el puntero: positivo baja, negativo sube.",
        "parameters": {
            "type": "object",
            "properties": {"cantidad": {"type": "integer", "description": "Pasos, de -20 a 20."}},
            "required": ["cantidad"],
        },
    },
    "pedir_control": {
        "description": (
            "Le pide a la persona que tome el control de tu computadora. Usala para lo que no te toca hacer a "
            "vos: contraseñas, códigos, pagos, captchas, datos personales o algo que no sabés resolver. "
            "Después terminá el turno y esperá."
        ),
        "parameters": {
            "type": "object",
            "properties": {"motivo": {"type": "string", "description": "Qué necesitás que haga, en una frase."}},
            "required": ["motivo"],
        },
    },
    "boveda_lista": {
        "description": (
            "Las claves que la persona te guardó en tu bóveda: nombre, sitio y usuario. Las claves no las ves "
            "nunca; para usarlas está boveda_escribir."
        ),
        "parameters": {"type": "object", "properties": {}},
    },
    "boveda_escribir": {
        "description": (
            "Escribe el usuario o la clave de una entrada de tu bóveda donde está el cursor. Antes: abrí la página "
            "de ingreso de ese sitio en Chromium y hacé clic en el campo. La computadora sólo la escribe si la "
            "página es de ese sitio (https) y, para la clave, si el campo es de contraseña. No toca Enter."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "nombre": {"type": "string", "description": "El nombre de la entrada, como sale en boveda_lista."},
                "campo": {"type": "string", "enum": ["usuario", "clave"]},
            },
            "required": ["nombre", "campo"],
        },
    },
}

#: Las herramientas del correo de un bot (`bots/mail_tools.NOMBRES_CORREO`, un test cuida que sean las
#: mismas): todas aceptan `cuenta`, porque un bot puede llevar varias (12/12/2026).
HERRAMIENTAS_DE_CORREO: tuple[str, ...] = (
    "buscar_correo",
    "leer_correo",
    "leer_hilo",
    "leer_adjunto",
    "ver_etiquetas",
    "crear_etiqueta",
    "ordenar_correos",
    "crear_borrador",
    "editar_borrador",
    "ver_borradores",
    "ver_filtros",
    "crear_filtro",
    "borrar_filtro",
    "proponer_envio",
)
for _nombre in HERRAMIENTAS_DE_CORREO:
    _SCHEMAS[_nombre]["parameters"].setdefault("properties", {})["cuenta"] = {
        "type": "string",
        "description": "Qué cuenta usar, si tenés varias. Si falta, la primera.",
    }


def openai_tool_schemas(names: tuple[str, ...]) -> list[dict[str, Any]]:
    """Publica en formato OpenAI sólo las tools que el agente realmente despacha.

    Args:
        names: Salida de `WorkspaceTools.names()`.

    Returns:
        La lista para el campo `tools` del pedido.

    Raises:
        KeyError: Si una tool no tiene schema. Publicar una tool sin contrato es
            un bug de programación, no algo que el modelo deba descubrir.
    """
    return [{"type": "function", "function": {"name": name, **_SCHEMAS[name]}} for name in names]
