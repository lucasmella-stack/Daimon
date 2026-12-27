"""Genera el corpus del kernel y su bench desde una fuente única, y linta colisiones.

Por qué existe: escribir el corpus a mano y el bench a mano garantiza que se
desincronicen. Pasó cuatro veces — el bench esperaba `4` donde el corpus decía
`four`, esperaba `atomic` donde el modelo traducía "un cambio lógico". Con una
sola fuente eso es imposible por construcción: la pregunta y la respuesta
esperada salen del mismo campo que el texto inyectado.

El linter detecta pares confundibles SIN correr el modelo. El modo de falla
medido del kernel es la colisión entre hechos parecidos; encontrarla con 108
preguntas × 3 repeticiones cuesta minutos, encontrarla estáticamente cuesta un
segundo.

Uso:
    python scripts/build_kernel.py            # genera corpus + bench y linta
    python scripts/build_kernel.py --lint     # sólo linta, no escribe
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from difflib import SequenceMatcher
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SOURCE = REPO / "corpora" / "kernel.json"
CORPUS = REPO / "corpora" / "kernel_parasitcortex_corpus.md"
BENCH = REPO / "eval" / "kernel_facts_cases.jsonl"

STOP = {"de", "la", "el", "los", "las", "un", "una", "y", "o", "que", "en", "con",
        "para", "por", "es", "son", "del", "al", "se", "su", "lo", "no", "ni"}


def facts(data: dict) -> list[dict]:
    return [f for s in data["sections"] for f in s["facts"]]


def tokens(text: str) -> set[str]:
    raw = (w.strip(".,;:") for w in re.findall(r"[a-záéíóúñ0-9_./-]+", text.lower()))
    # No filtrar por longitud: "4" y "6" son respuestas legítimas.
    return {w for w in raw if w and w not in STOP}


NEGATIONS = ("ningun", "ninguna", "ningún", "no ", "nunca", "jamas", "jamás",
             "imposible", "prohibido")


def lint(data: dict) -> list[str]:
    """Devuelve las colisiones: pares de hechos que el modelo puede confundir."""
    fs = facts(data)
    problems = []

    # Un `value` en negativo vuelve invertido: se midió con rule3, cuyo valor era
    # "ningún error se traga" y el modelo respondía "no lo loggeás". El valor
    # debe afirmar la acción; la negación va en `not`.
    for f in fs:
        v = f["value"].lower()
        if v.startswith(NEGATIONS) and not f.get("allow_negative"):
            problems.append(
                f"valor en negativo (puede volver invertido): {f['key']}={f['value']!r} "
                f"— afirmá la acción y pasá la negación a `not`")

    seen: dict[str, str] = {}
    for f in fs:
        if f["key"] in seen:
            problems.append(f"clave duplicada: {f['key']}")
        seen[f["key"]] = f["value"]

    for i, a in enumerate(fs):
        for b in fs[i + 1:]:
            va, vb = a["value"].lower(), b["value"].lower()
            # Mismo valor exacto en dos claves: el modelo no puede decidir cuál.
            if va == vb and not (a.get("not") or b.get("not")):
                problems.append(
                    f"valor idéntico sin desambiguar: {a['key']} y {b['key']} = {va!r}")
                continue
            # Valores muy parecidos y ninguno se nombra al otro en su `not`.
            ratio = SequenceMatcher(None, va, vb).ratio()
            mentions = (b["key"].split(".")[-1] in (a.get("not") or "").lower()
                        or vb in (a.get("not") or "").lower()
                        or a["key"].split(".")[-1] in (b.get("not") or "").lower()
                        or va in (b.get("not") or "").lower())
            if ratio > 0.75 and not mentions:
                problems.append(
                    f"valores confundibles ({ratio:.2f}) sin `not` que los separe: "
                    f"{a['key']}={va!r} vs {b['key']}={vb!r}")
            # Preguntas casi iguales: dos hechos compitiendo por la misma consulta.
            qa, qb = tokens(a["ask"]), tokens(b["ask"])
            if qa and qb and len(qa & qb) / len(qa | qb) > 0.7:
                problems.append(
                    f"preguntas casi idénticas: {a['key']} y {b['key']}")
    return problems


#: Lo último que lee el modelo. Sin este cierre (y con el encabezado viejo, «nunca adivines», «si
#: no está cargado, decilo») el modelo chico trataba cualquier pedido como una consulta al manual:
#: en 16 pedidos comunes × 3 semillas se negaba 4 veces («no tengo acceso a módulos de recetas»),
#: pedía contexto 14 y recitaba su identidad 12. Con el encuadre nuevo: 0, 7 y 1 (sin kernel pide
#: contexto 18 veces). Medido el 28/11 contra Gemma 4 E2B; el resto del encuadre está en
#: `chat_pipeline._KERNEL_LEAD`.
CLOSING = [
    "---",
    "Fin del manual. Si el pedido no es sobre Daimon, hacelo directamente y completo, en el idioma de la persona.",
    "Ante un pedido abierto (una recomendación, una lista, un plan) elegí vos una opción razonable y entregala,",
    "y al final ofrecé ajustarla: no contestes con preguntas. Preguntá sólo cuando falta un dato sin el cual es",
    "imposible hacerlo (qué archivo, qué lugar, qué fecha).",
]


def render_corpus(data: dict) -> str:
    """El corpus inyectado. Cada hecho afirma qué es y qué no es, en su propio lugar.

    El `not` va pegado al hecho y no en una card al final: la card gana por
    recencia pero contamina preguntas ajenas (se midió: preguntado por CSS, el
    modelo arrastró el par var/any de la card).
    """
    out = [
        "# Daimon kernel — contexto operativo siempre residente",
        "",
        "Esto lo estudiaste y lo recordás. Es cierto en toda sesión, antes de",
        "conocer la tarea. El detalle de cada dominio técnico vive en módulos,",
        "listados al final.",
        "",
        "## Hechos canónicos (clave = valor)",
        "",
        "Exactos y autoritativos sobre Daimon: cuando te pregunten por uno, usalo textual.",
        "",
    ]
    for f in facts(data):
        out.append(f"- {f['key']} = {f['value']}")
    out.append("")
    out.append("---")

    for section in data["sections"]:
        out += ["", f"## {section['title']}", ""]
        for f in section["facts"]:
            out.append(f"**{f['key']} = {f['value']}.** {f['is'].capitalize()}.")
            if f.get("not"):
                out.append(f"No es {f['not']}.")
            out.append("")

    out += ["## Módulos disponibles a demanda", "",
            "Son punteros, no contenido. Sabés que el módulo existe y qué cubre; sus",
            "hechos se cargan sólo cuando la tarea toca ese dominio. Que un tema no",
            "tenga módulo no te impide contestar: respondé con lo que sabés.", ""]
    for name, desc in data["modules"]:
        out.append(f"- `{name}` — {desc}")
    out += ["", *CLOSING, ""]
    return "\n".join(out)


def render_bench(data: dict) -> list[dict]:
    """Un caso por hecho, con la respuesta esperada derivada del mismo campo que
    el texto inyectado — así no pueden desincronizarse.

    El scoring es por solapamiento de palabras de contenido, no por substring
    exacto: se midió que el modelo responde correcto con otra conjugación
    ("Decí lo que no verificaste" contra "decir lo que no verificaste") o
    parafraseando el `is` en vez del `value`. Penalizar eso mide redacción, no
    conocimiento.
    """
    cases = []
    for f in facts(data):
        parts = [p.strip() for p in f["value"].split(",") if p.strip()]
        case = {"id": f["key"].replace("daimon.", "").replace(".", "_"),
                "headroom": True, "scope": "kernel", "q": f["ask"], "key": f["key"]}
        if len(parts) > 1:
            # Listas: se exigen todos los elementos, y la pregunta lo pide explícito.
            case["expect_all"] = parts
            case["q"] = f["ask"] + " Nombralos todos."
        else:
            # Acepta el valor o la definición: las dos son respuestas correctas.
            case["expect_words"] = [sorted(tokens(f["value"])), sorted(tokens(f["is"]))]
            case["expect"] = [f["value"]]
        cases.append(case)
    return cases


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lint", action="store_true", help="sólo lintar, no escribir")
    args = ap.parse_args()

    data = json.loads(SOURCE.read_text(encoding="utf-8"))
    problems = lint(data)
    if problems:
        print(f"LINT: {len(problems)} colisiones\n")
        for p in problems:
            print(f"  ✗ {p}")
    else:
        print("LINT: sin colisiones")
    if args.lint:
        return 1 if problems else 0

    corpus = render_corpus(data)
    CORPUS.write_text(corpus, encoding="utf-8")
    cases = render_bench(data)
    BENCH.write_text("\n".join(json.dumps(c, ensure_ascii=False) for c in cases) + "\n",
                     encoding="utf-8")
    n = len(facts(data))
    print(f"\ncorpus: {len(corpus)} chars ≈ {len(corpus)//4} tokens, {n} hechos "
          f"({len(corpus)//4//max(n,1)} tok/hecho)")
    print(f"bench:  {len(cases)} casos, derivados de los mismos hechos")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
