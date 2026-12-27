"""Estudio de Proyectos: un resumen, un esquema o un cuestionario de un documento.

Lo trae de MonkeyGrab (su modo Estudio vive sólo en su web, no en el servicio que usa Daimon), pero
lo arma Daimon: lee el texto del documento, le pide al modelo elegido en Proyectos la pieza en JSON
y la valida antes de devolverla. Una respuesta que no respeta el formato es un error propio (422),
no un 500: otro modelo quizás sí lo respete. Nada se inventa ni se rellena.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

StudyKind = Literal["summary", "outline", "quiz"]

#: Lo que entra del documento. La charla local tiene 8192 tokens de ventana: ~12 000 caracteres
#: dejan lugar a la consigna y a la respuesta. Lo que pasa de ahí se corta y se avisa.
MAX_DOCUMENT_CHARS = 12_000
#: Los números de la consigna. El validador recorta lo que pase de ahí (un sexto ítem o un cuarto
#: nivel no son un error del modelo que amerite tirar todo), y exige al menos uno.
QUIZ_QUESTIONS = 5
KEY_POINTS_MIN, KEY_POINTS_MAX = 3, 7
OUTLINE_DEPTH = 3

#: `complete(model, messages) -> texto`: la llamada cruda al modelo elegido (sin módulos ni misMEM).
Complete = Callable[[str | None, list[dict[str, str]]], str]


class StudyMalformed(ValueError):
    """El modelo contestó, pero no con la forma pedida."""


class Summary(BaseModel):
    title: str = Field(min_length=1)
    summary: str = Field(min_length=1)
    key_points: list[str] = Field(min_length=1)

    @field_validator("key_points")
    @classmethod
    def _at_most(cls, points: list[str]) -> list[str]:
        return points[:KEY_POINTS_MAX]


class OutlineNode(BaseModel):
    title: str = Field(min_length=1)
    children: list[OutlineNode] = Field(default_factory=list)


def _prune(node: OutlineNode, level: int) -> OutlineNode:
    children = [] if level >= OUTLINE_DEPTH else [_prune(child, level + 1) for child in node.children]
    return OutlineNode(title=node.title, children=children)


class Outline(BaseModel):
    title: str = Field(min_length=1)
    sections: list[OutlineNode] = Field(min_length=1)

    @field_validator("sections")
    @classmethod
    def _depth(cls, sections: list[OutlineNode]) -> list[OutlineNode]:
        return [_prune(section, 1) for section in sections]


class QuizQuestion(BaseModel):
    question: str = Field(min_length=1)
    options: list[str] = Field(min_length=4, max_length=4)
    answer: int = Field(ge=0, le=3)
    explanation: str = ""


class Quiz(BaseModel):
    questions: list[QuizQuestion] = Field(min_length=1)

    @field_validator("questions")
    @classmethod
    def _at_most(cls, questions: list[QuizQuestion]) -> list[QuizQuestion]:
        return questions[:QUIZ_QUESTIONS]


_SHAPES: dict[str, tuple[type[BaseModel], str]] = {
    "summary": (
        Summary,
        'un resumen: {"title": "...", "summary": "un párrafo de 4 a 6 oraciones", '
        f'"key_points": ["de {KEY_POINTS_MIN} a {KEY_POINTS_MAX} ideas clave, una oración cada una"]}}',
    ),
    "outline": (
        Outline,
        f"un esquema de los temas en el orden del documento, hasta {OUTLINE_DEPTH} niveles: "
        '{"title": "...", "sections": [{"title": "...", "children": [{"title": "...", "children": []}]}]}',
    ),
    "quiz": (
        Quiz,
        f'un cuestionario de {QUIZ_QUESTIONS} preguntas de opción múltiple: {{"questions": [{{"question": "...", '
        '"options": ["cuatro opciones"], "answer": índice de la correcta de 0 a 3, '
        '"explanation": "por qué es la correcta, según el documento"}]}',
    ),
}


def document_text(path: Path, media_type: str) -> str:
    """El texto de una fuente: el PDF página por página; Markdown y texto tal cual."""
    if media_type == "application/pdf":
        from pypdf import PdfReader
        from pypdf.errors import PyPdfError

        # Un PDF roto es un problema del documento (422), no del host: pypdf no lanza ValueError.
        try:
            pages = [page.extract_text() or "" for page in PdfReader(str(path)).pages]
        except PyPdfError as exc:
            raise ValueError(f"no se pudo leer el PDF: {exc}") from exc
        text = "\n\n".join(page.strip() for page in pages if page.strip())
    else:
        text = path.read_text(encoding="utf-8", errors="replace")
    if not text.strip():
        raise ValueError("el documento no tiene texto que leer (¿un PDF escaneado?)")
    return text


def _messages(kind: StudyKind, name: str, text: str, focus: str | None = None) -> list[dict[str, str]]:
    _, shape = _SHAPES[kind]
    system = (
        "Armás material de estudio a partir de UN documento. Usá sólo lo que dice el documento: "
        "nada de afuera. Escribí en castellano. Contestá únicamente con JSON válido, sin texto "
        f"antes ni después y sin bloques de código. La forma es {shape}."
    )
    request = f"Documento «{name}»:\n\n{text}"
    if focus and focus.strip():
        # Lo que la persona escribió en el cuadro: orienta el material, no suma contenido de afuera.
        request += f"\n\nEnfocalo en esto que pidió la persona: {focus.strip()}"
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": request},
    ]


def _json_of(reply: str) -> Any:
    """El objeto JSON de la respuesta, aunque venga entre ``` o con una frase antes: de la primera llave a la última."""
    cleaned = reply.strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start < 0 or end <= start:
        raise StudyMalformed("el modelo no devolvió JSON")
    try:
        return json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as exc:
        raise StudyMalformed(f"el JSON del modelo no se puede leer: {exc.msg}") from exc


def build_study(
    kind: StudyKind,
    name: str,
    text: str,
    complete: Complete,
    model: str | None = None,
    focus: str | None = None,
) -> dict[str, Any]:
    """La pieza de estudio validada, y si el documento se cortó para entrar."""
    truncated = len(text) > MAX_DOCUMENT_CHARS
    reply = complete(model, _messages(kind, name, text[:MAX_DOCUMENT_CHARS], focus))
    schema, _ = _SHAPES[kind]
    try:
        artifact = schema.model_validate(_json_of(reply))
    except ValidationError as exc:
        first = exc.errors()[0]
        where = ".".join(str(part) for part in first["loc"]) or "la raíz"
        raise StudyMalformed(f"el modelo no respetó la forma ({where}: {first['msg']})") from exc
    return {"kind": kind, "document": name, "artifact": artifact.model_dump(), "truncated": truncated}
