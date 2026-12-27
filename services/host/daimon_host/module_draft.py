"""Armar un módulo a partir de lo que la persona pide, y probarlo antes de guardarlo (29/11/2026).

Hasta acá un módulo se creaba pegando a mano el nombre, las palabras clave y el manual: nada
comprobaba que sirviera. Ahora la persona escribe de qué lo quiere (y, si tiene, pega la
documentación), un modelo redacta el borrador siguiendo la guía de los módulos, y el host
lo pone a prueba con dos cosas:

1. `problems`: lo que se ve sin modelo. Que tenga la forma de un módulo (datos clave arriba, tamaño
   que entra en un turno, palabras clave que disparan) y que cada pregunta de prueba tenga su
   respuesta escrita en el manual.
2. `try_out`: las preguntas de prueba hechas al modelo local con el manual adelante, igual que en
   el chat. Si con el manual no las contesta, el módulo no sirve como está.

Esto prueba que el módulo funciona, no que lo que dice sea verdad: si el modelo que lo escribió
se equivocó en un dato y no había documentación pegada, la prueba pasa igual. Por eso el panel
muestra el borrador para leerlo antes de guardar, y dice quién lo escribió.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass, field

from .kernel_modules import MAX_KEYWORD_CHARS, module_id_for

#: Lo que entra de un módulo en un turno: el armador de los de fábrica corta ahí.
MAX_DRAFT_CHARS = 6000
MIN_DRAFT_CHARS = 500
#: Los datos clave van arriba y enteros dentro de este tramo.
FACTS_WINDOW = 900
MIN_FACTS = 3
MIN_KEYWORDS, MAX_DRAFT_KEYWORDS = 3, 12
MIN_QUESTIONS = 4
MAX_DESCRIPTION_CHARS = 2000
MAX_SOURCE_CHARS = 40_000
#: Con cuántas preguntas bien contestadas el módulo se da por bueno.
PASS_RATIO = 0.8

_ID = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
_FACT = re.compile(r"^\s*[-*]\s*[\w./ -]{2,60}\s*=\s*\S.*$", re.MULTILINE)
_PLACEHOLDER = re.compile(r"\bTODO\b|lorem ipsum|\[\s*\.\.\.\s*\]|<completar>|\bXXX\b", re.IGNORECASE)

SCHEMA = {
    "type": "object",
    "properties": {
        "nombre": {"type": "string"},
        "palabras_clave": {"type": "array", "items": {"type": "string"}},
        "manual": {"type": "string"},
        "preguntas": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"pregunta": {"type": "string"}, "respuesta": {"type": "string"}},
                "required": ["pregunta", "respuesta"],
            },
        },
    },
    "required": ["nombre", "palabras_clave", "manual", "preguntas"],
}

_GUIDE = f"""Escribís un módulo de conocimiento para un asistente: un manual corto que el asistente lee \
cuando la pregunta nombra una de sus palabras clave. Devolvé un JSON con estos campos:

- "nombre": una o dos palabras en minúsculas, sin espacios ni tildes (letras, números y guiones).
- "palabras_clave": entre {MIN_KEYWORDS} y {MAX_DRAFT_KEYWORDS} palabras o frases cortas que alguien \
escribiría al preguntar por esto. La primera es el nombre del tema tal como se escribe (por ejemplo \
"rsync"); las demás, sus comandos o términos propios. Nada de palabras comunes.
- "manual": el texto, de entre {MIN_DRAFT_CHARS} y {MAX_DRAFT_CHARS - 500} caracteres, con esta forma exacta:
  primero una línea de título que empieza con "# "; después la sección "## Datos clave (clave = valor)" \
con al menos {MIN_FACTS} renglones "- clave = valor" (los datos exactos: comandos, números, nombres), por \
ejemplo "- rsync.copiar = rsync -a origen/ destino/"; cada renglón lleva el signo igual. Todo ese \
bloque tiene que entrar en los primeros {FACTS_WINDOW} caracteres. Después, secciones "## " con lo que hay \
que saber para usarlo, en prosa breve y con los comandos o valores exactos.
- "preguntas": al menos {MIN_QUESTIONS} preguntas de prueba, cada una con su "respuesta": un dato corto \
(un comando, un número, un nombre) que esté escrito tal cual en el manual. Cada pregunta tiene que \
nombrar al menos una palabra clave.

Reglas: escribí sólo lo que sabés con certeza; un dato dudoso no va. No inventes comandos, opciones ni \
versiones. Sin nombres de personas reales. Si hay documentación pegada, usá sólo lo que dice ahí."""


class DraftError(ValueError):
    """El modelo no entregó un borrador que se pueda leer."""


@dataclass(frozen=True)
class Draft:
    name: str
    keywords: list[str]
    content: str
    #: (pregunta, dato que tiene que aparecer en la respuesta)
    questions: list[tuple[str, str]] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "name": self.name,
            "keywords": self.keywords,
            "content": self.content,
            "questions": [{"question": q, "expected": a} for q, a in self.questions],
        }


def writer_messages(description: str, source: str = "") -> list[dict[str, str]]:
    """Lo que se le manda al modelo que redacta."""
    asked = f"Tema del módulo, en palabras de la persona:\n{description.strip()[:MAX_DESCRIPTION_CHARS]}"
    if source.strip():
        asked += f"\n\nDocumentación pegada (usá sólo esto):\n{source.strip()[:MAX_SOURCE_CHARS]}"
    return [{"role": "system", "content": _GUIDE}, {"role": "user", "content": asked}]


#: Cuántas veces se le devuelve el borrador al modelo con lo que le falta.
MAX_REVISIONS = 2


def revision_messages(messages: list[dict[str, str]], raw: str, found: list[str]) -> list[dict[str, str]]:
    """La misma charla, con el borrador que entregó y lo que no cumple, para que lo corrija."""
    listed = "\n".join(f"- {problem}" for problem in found[:12])
    return [
        *messages,
        {"role": "assistant", "content": raw},
        {
            "role": "user",
            "content": f"El borrador todavía no cumple la guía:\n{listed}\nDevolvé el JSON entero otra vez, corregido.",
        },
    ]


def parse_draft(raw: str) -> Draft:
    """El borrador que escribió el modelo. `DraftError` si no es el JSON pedido."""
    text = raw.strip()
    # Algunos modelos envuelven el JSON en un bloque de código aunque se les pida que no.
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise DraftError("El modelo no devolvió el borrador en el formato pedido.") from exc
    if not isinstance(data, dict):
        raise DraftError("El modelo no devolvió el borrador en el formato pedido.")
    keywords = data.get("palabras_clave")
    questions = data.get("preguntas")
    if not isinstance(keywords, list) or not isinstance(questions, list):
        raise DraftError("Al borrador le faltan las palabras clave o las preguntas de prueba.")
    pairs = [
        (str(item.get("pregunta") or "").strip(), str(item.get("respuesta") or "").strip())
        for item in questions
        if isinstance(item, dict)
    ]
    return Draft(
        name=module_id_for(str(data.get("nombre") or "")),
        keywords=[str(word).strip() for word in keywords if str(word).strip()],
        content=str(data.get("manual") or "").strip(),
        questions=[(q, a) for q, a in pairs if q and a],
    )


def _plain(text: str) -> str:
    """Minúsculas, sin tildes y con los espacios colapsados."""
    folded = unicodedata.normalize("NFD", text.lower())
    folded = "".join(c for c in folded if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", folded).strip()


def problems(draft: Draft, taken: Callable[[str], bool] = lambda _id: False) -> list[str]:
    """Por qué este borrador todavía no es un módulo que se pueda guardar. Vacío si está bien.

    Args:
        taken: Si ya hay un módulo con ese nombre.
    """
    found: list[str] = []
    if not _ID.match(draft.name):
        found.append("El nombre tiene que tener entre 2 y 40 letras, números o guiones.")
    elif taken(draft.name):
        found.append(f"Ya hay un módulo que se llama {draft.name}.")
    words = {_plain(word) for word in draft.keywords}
    if not MIN_KEYWORDS <= len(words) <= MAX_DRAFT_KEYWORDS:
        found.append(f"Tiene que tener entre {MIN_KEYWORDS} y {MAX_DRAFT_KEYWORDS} palabras clave distintas.")
    if any(len(word) > MAX_KEYWORD_CHARS for word in draft.keywords):
        found.append(f"Una palabra clave pasa de {MAX_KEYWORD_CHARS} caracteres.")
    size = len(draft.content)
    if size < MIN_DRAFT_CHARS:
        found.append(f"El manual es muy corto ({size} caracteres): con menos de {MIN_DRAFT_CHARS} no enseña nada.")
    if size > MAX_DRAFT_CHARS:
        found.append(f"El manual pasa de {MAX_DRAFT_CHARS} caracteres ({size}): no entra entero en un turno.")
    if len(_FACT.findall(draft.content[:FACTS_WINDOW])) < MIN_FACTS:
        found.append(
            f"Faltan los datos clave arriba: al menos {MIN_FACTS} renglones «- clave = valor» "
            f"en los primeros {FACTS_WINDOW} caracteres."
        )
    if _PLACEHOLDER.search(draft.content):
        found.append("El manual tiene partes sin completar.")
    if len(draft.questions) < MIN_QUESTIONS:
        found.append(f"Hacen falta al menos {MIN_QUESTIONS} preguntas de prueba.")
    # Cada pregunta se revisa siempre, no sólo cuando faltan: con cuatro o más, una que no prueba
    # nada pasaba sin decirse.
    for question, expected in draft.questions:
        found.extend(_question_problems(draft, question, expected))
    return found


def _question_problems(draft: Draft, question: str, expected: str) -> list[str]:
    """Por qué una pregunta de prueba no sirve para probar este módulo."""
    found = []
    if _plain(expected) not in _plain(draft.content):
        found.append(f"La respuesta de «{question}» ({expected}) no está escrita en el manual.")
    words = {_plain(word) for word in draft.keywords}
    if words and not any(word in _plain(question) for word in words):
        found.append(f"«{question}» no nombra ninguna palabra clave: el chat no usaría el módulo.")
    return found


def with_usable_questions(draft: Draft) -> Draft:
    """El mismo borrador, sólo con las preguntas que sirven para probarlo.

    Una pregunta cuya respuesta no está en el manual, o que no nombra ninguna palabra clave, no
    prueba nada. El modelo chico escribe varias así; si con las que quedan alcanza, no hace falta
    devolverle el borrador entero.
    """
    usable = [(q, a) for q, a in draft.questions if not _question_problems(draft, q, a)]
    # Si faltan, se arman con los datos clave del propio manual: «clave = valor» ya es una
    # pregunta con su respuesta, y es justo lo que el módulo tiene que saber decir.
    asked = {_plain(a) for _q, a in usable}
    for key, value in key_facts(draft.content):
        if len(usable) >= MIN_QUESTIONS:
            break
        question = f"Según el módulo {draft.name}, ¿cuál es el valor de «{key}»?"
        if _plain(value) in asked or _question_problems(draft, question, value):
            continue
        usable.append((question, value))
        asked.add(_plain(value))
    return Draft(name=draft.name, keywords=draft.keywords, content=draft.content, questions=usable)


#: Un dato clave con un valor tan largo no sirve de respuesta esperada: nadie lo repite entero.
MAX_FACT_ANSWER_CHARS = 80
_FACT_PARTS = re.compile(r"^\s*[-*]\s*([\w./ -]{2,60}?)\s*=\s*(\S.*?)\s*$", re.MULTILINE)


def key_facts(content: str) -> list[tuple[str, str]]:
    """Los renglones «- clave = valor» del principio del manual, con valor corto."""
    return [
        (key.strip(), value.strip().strip("`"))
        for key, value in _FACT_PARTS.findall(content[:FACTS_WINDOW])
        if len(value.strip()) <= MAX_FACT_ANSWER_CHARS
    ]


Ask = Callable[[str, str], str]


def try_out(draft: Draft, ask: Ask) -> list[dict]:
    """Las preguntas de prueba hechas al modelo con el manual adelante, como en el chat.

    Args:
        ask: `(manual, pregunta) -> respuesta` del modelo local. Si falla, esa pregunta no pasa.
    """
    results = []
    for question, expected in draft.questions:
        try:
            answer = ask(draft.content, question).strip()
        except Exception as exc:  # noqa: BLE001 — una pregunta sin respuesta es una pregunta que no pasó
            answer = f"(el modelo no contestó: {type(exc).__name__})"
        results.append(
            {
                "question": question,
                "expected": expected,
                "answer": answer[:400],
                "ok": _plain(expected) in _plain(answer),
            }
        )
    return results


def passes(found: list[str], answers: list[dict]) -> bool:
    """Si el borrador se puede guardar: sin problemas de forma y con las preguntas contestadas."""
    if found or not answers:
        return False
    return sum(1 for item in answers if item["ok"]) >= PASS_RATIO * len(answers)
