# Adapted from Aider (Apache-2.0) — original: aider/repomap.py (get_ranked_tags: el grafo de
# referencias, sus pesos y el reparto del ranking; el presupuesto por búsqueda binaria)
"""El mapa del repo: lo más relevante para la tarea, en pocas líneas.

Sin mapa, el agente arranca a ciegas: `list_dir` de a un nivel y `grep_search`, y con
un modelo chico eso se come los pasos (el investigador gastó 39 llamadas leyendo WCP
el 21/10). Aider le da al modelo, antes de empezar, un resumen de los archivos y sus
definiciones ordenado por importancia.

Es la idea de Aider sin sus dependencias (el host sigue con las suyas):
- Las definiciones y referencias de Python salen de `ast`; las de los demás lenguajes,
  de sus palabras clave (como `write_guard`). Menos preciso que tree-sitter en TS o Rust.
- Un archivo que usa un nombre que otro define apunta a ese otro, con los pesos de
  Aider: lo que nombra la tarea x10, los nombres largos y compuestos x10, los privados
  y los que define media base x0.1, y la raíz cuadrada de las veces que se usa.
- Un PageRank propio (unas líneas, sin networkx), empujado hacia los archivos y
  nombres que menciona la tarea, reparte la importancia entre las definiciones.
- Entran las que caben en el presupuesto de tokens (búsqueda binaria, como Aider).
"""

from __future__ import annotations

import ast
import logging
import math
import os
import re
import subprocess
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from .workspace_tools import SKIP_DIRS
from .write_guard import _ARROW_FUNCTION, _KEYWORD_DEFINITION, _KEYWORD_SUFFIXES

logger = logging.getLogger(__name__)

CHARS_PER_TOKEN = 3
MAX_FILES = 3_000
MAX_FILE_BYTES = 200_000
_IDENT = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{2,}\b")
_SIGNATURE_CHARS = 140


@dataclass(frozen=True)
class Definition:
    """Una función, clase o método: dónde está y cómo se ve su primera línea."""

    name: str
    line: int
    signature: str


def file_tags(path: Path, rel: str) -> tuple[list[Definition], Counter[str]]:
    """Lo que define el archivo y los nombres que usa (con cuántas veces)."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return [], Counter()
    lines = text.splitlines()
    if rel.endswith((".py", ".pyi")):
        parsed = _python_tags(text, lines)
        if parsed is not None:
            return parsed
    defs = []
    for number, line in enumerate(lines, start=1):
        found = _KEYWORD_DEFINITION.match(line) or _ARROW_FUNCTION.match(line)
        if found:
            defs.append(Definition(found.group(1), number, line.strip()[:_SIGNATURE_CHARS]))
    return defs, Counter(_IDENT.findall(text))


def _python_tags(text: str, lines: list[str]) -> tuple[list[Definition], Counter[str]] | None:
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    defs: list[Definition] = []

    def add(node: ast.AST, name: str) -> None:
        line = node.lineno  # type: ignore[attr-defined]
        defs.append(Definition(name, line, lines[line - 1].strip()[:_SIGNATURE_CHARS]))

    for node in tree.body:
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            add(node, node.name)
            if isinstance(node, ast.ClassDef):
                for child in node.body:
                    if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef):
                        add(child, f"{node.name}.{child.name}")
    refs: Counter[str] = Counter()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            refs[node.id] += 1
        elif isinstance(node, ast.Attribute):
            refs[node.attr] += 1
        elif isinstance(node, ast.alias):
            refs[node.name.rsplit(".", 1)[-1]] += 1
    return defs, refs


def pagerank(
    nodes: list[str], edges: list[tuple[str, str, float]], personalization: dict[str, float], damping: float = 0.85
) -> dict[str, float]:
    """El PageRank de siempre por iteración; `personalization` empuja hacia esos nodos."""
    if not nodes:
        return {}
    total = sum(personalization.values())
    prior = {n: personalization.get(n, 0.0) / total for n in nodes} if total else {n: 1 / len(nodes) for n in nodes}
    out_weight: dict[str, float] = defaultdict(float)
    for src, _dst, weight in edges:
        out_weight[src] += weight
    rank = dict(prior)
    for _ in range(40):
        dangling = sum(rank[n] for n in nodes if out_weight[n] == 0)
        nxt = {n: (1 - damping) * prior[n] + damping * dangling * prior[n] for n in nodes}
        for src, dst, weight in edges:
            nxt[dst] += damping * rank[src] * weight / out_weight[src]
        rank = nxt
    return rank


def build_repo_map(root: Path, *, task: str, budget_tokens: int) -> str:
    """El mapa listo para el pedido: archivo y, debajo, `línea│firma` de lo que más pesa."""
    root = root.resolve()
    files = _code_files(root)
    if not files or budget_tokens <= 0:
        return ""
    mentioned = set(_IDENT.findall(task))
    task_words = _task_words(task)
    defines: dict[str, set[str]] = defaultdict(set)
    definitions: dict[tuple[str, str], Definition] = {}
    references: dict[str, Counter[str]] = defaultdict(Counter)
    personalization: dict[str, float] = {}
    file_words: dict[str, Counter[str]] = {}
    for rel in files:
        defs, refs = file_tags(root / rel, rel)
        for definition in defs:
            short = definition.name.rsplit(".", 1)[-1]
            defines[short].add(rel)
            definitions[(rel, definition.name)] = definition
        for ident, count in refs.items():
            references[ident][rel] += count
        # "MCP" en la tarea engancha con `MCPToolInfo`: las partes de los nombres que el
        # archivo usa o define, contra las palabras de la tarea (con cuántas veces).
        words: Counter[str] = Counter()
        for ident, count in [*((d.name, 1) for d in defs), *refs.items()]:
            for word in _matching(_parts(ident), task_words):
                words[word] += count
        file_words[rel] = words
    # Una palabra que está en medio repo (el nombre del proyecto, "wcp") no distingue nada.
    spread = Counter(word for words in file_words.values() for word in words)
    telling = {word for word, count in spread.items() if count <= max(1, len(files) // 4)}
    scores = {rel: sum(c for w, c in words.items() if w in telling) for rel, words in file_words.items()}
    top = max(scores.values(), default=0) or 1
    for rel in files:
        path = Path(rel)
        boost = 1.0 if rel in task or path.name in task or ({path.stem, *path.parts} & mentioned) else 0.0
        boost += scores[rel] / top
        if boost:
            personalization[rel] = boost
    edges: list[tuple[str, str, float, str]] = []
    for ident, definers in defines.items():
        weight = _ident_weight(
            ident, mentioned | ({ident} if _matching(_parts(ident), task_words) else set()), len(definers)
        )
        users = references.get(ident) or Counter()
        if not users:
            edges += [(definer, definer, 0.1, ident) for definer in definers]
        for user, count in users.items():
            for definer in definers:
                edges.append((user, definer, weight * math.sqrt(count), ident))
    nodes = sorted({*files, *(e[0] for e in edges), *(e[1] for e in edges)})
    ranks = pagerank(nodes, [(s, d, w) for s, d, w, _ in edges], personalization)
    out_weight: dict[str, float] = defaultdict(float)
    for src, _dst, weight, _ in edges:
        out_weight[src] += weight
    ranked: dict[tuple[str, str], float] = defaultdict(float)
    for src, dst, weight, ident in edges:
        ranked[(dst, ident)] += ranks[src] * weight / out_weight[src]
    by_short: dict[tuple[str, str], list[Definition]] = defaultdict(list)
    for (file, name), definition in definitions.items():
        by_short[(file, name.rsplit(".", 1)[-1])].append(definition)
    # Los tests cuentan como quien usa el código (lo empujan), pero sus definiciones no van al
    # mapa: `test_algo` no le dice al agente dónde está nada.
    ordered = [
        (rel, definition)
        for (rel, ident), _score in sorted(ranked.items(), key=lambda item: (-item[1], item[0]))
        if not _is_test(rel)
        for definition in by_short.get((rel, ident), [])
    ]
    file_rank = sorted(files, key=lambda rel: (-ranks.get(rel, 0.0), rel))
    return _fit(ordered, [rel for rel in file_rank if not _is_test(rel)], budget_tokens * CHARS_PER_TOKEN)


def _is_test(rel: str) -> bool:
    path = Path(rel)
    name = path.name
    return (
        bool({"tests", "test", "__tests__", "http_tests"} & set(path.parts[:-1]))
        or name.startswith("test_")
        or ".test." in name
        or ".spec." in name
        or name.endswith("_test.py")
    )


_STOPWORDS = frozenset(
    {
        "que",
        "como",
        "donde",
        "cual",
        "cuales",
        "una",
        "uno",
        "unos",
        "unas",
        "los",
        "las",
        "del",
        "por",
        "para",
        "con",
        "sin",
        "esta",
        "este",
        "esto",
        "ese",
        "esa",
        "hay",
        "sus",
        "cuando",
        "mismo",
        "misma",
        "dos",
        "tres",
        "cita",
        "archivo",
        "funcion",
        "the",
        "and",
        "for",
        "with",
        "from",
    }
)


def _task_words(task: str) -> set[str]:
    plain = unicodedata.normalize("NFD", task).encode("ascii", "ignore").decode().lower()
    return {word for word in re.findall(r"[a-z0-9]{3,}", plain) if word not in _STOPWORDS}


def _matching(parts: set[str], task_words: set[str]) -> set[str]:
    """Las palabras de la tarea que enganchan con estas partes: iguales, o con la misma raíz de
    seis letras, que cruza castellano e inglés ("transformaciones" ~ transform, "conflicto" ~ conflict)."""
    found = parts & task_words
    for word in task_words - found:
        if len(word) >= 6 and any(len(part) >= 6 and part[:6] == word[:6] for part in parts):
            found.add(word)
    return found


def _parts(ident: str) -> set[str]:
    """`MCPToolInfo` -> {mcp, tool, info}; `classify_tool` -> {classify, tool}."""
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", ident))
    return {part.lower() for part in re.split(r"[\s_]+", spaced) if len(part) >= 3}


def _ident_weight(ident: str, mentioned: set[str], definers: int) -> float:
    weight = 1.0
    compound = "_" in ident or (any(c.isupper() for c in ident) and any(c.islower() for c in ident))
    if ident in mentioned:
        weight *= 10
    if compound and len(ident) >= 8:
        weight *= 10
    if ident.startswith("_"):
        weight *= 0.1
    if definers > 5:
        weight *= 0.1
    return weight


def _fit(ordered: list[tuple[str, Definition]], files: list[str], budget_chars: int) -> str:
    """Las definiciones que entran en tres cuartos del presupuesto (búsqueda binaria), y con
    lo que sobra, los nombres de los archivos que quedaron afuera: `classifier.py` a la vista
    ya orienta, aunque no entren sus funciones."""
    low, high, count = 0, len(ordered), 0
    while low <= high:
        middle = (low + high) // 2
        if len(_render(ordered[:middle])) <= budget_chars * 3 // 4:
            count, low = middle, middle + 1
        else:
            high = middle - 1
    text = _render(ordered[:count])
    shown = {file for file, _ in ordered[:count]}
    rest: list[str] = []
    for rel in files:
        if rel in shown:
            continue
        candidate = "Otros archivos: " + ", ".join([*rest, rel])
        if len(text) + 1 + len(candidate) > budget_chars:
            break
        rest.append(rel)
    if rest:
        text = f"{text}\nOtros archivos: {', '.join(rest)}" if text else f"Otros archivos: {', '.join(rest)}"
    return text


def _render(chosen: list[tuple[str, Definition]]) -> str:
    by_file: dict[str, list[Definition]] = {}
    for file, definition in chosen:
        by_file.setdefault(file, []).append(definition)
    blocks = []
    for file, defs in by_file.items():
        lines = [f"  {d.line}│{d.signature}" for d in sorted(defs, key=lambda d: d.line)]
        blocks.append("\n".join([file, *lines]))
    return "\n".join(blocks)


def _code_files(root: Path) -> list[str]:
    """Los archivos de código del repo: los versionados si es git, si no, recorriendo."""
    tracked = _git_files(root)
    candidates = tracked if tracked is not None else _walk(root)
    files = []
    for rel in candidates:
        path = Path(rel)
        if path.suffix.lower() not in _KEYWORD_SUFFIXES or any(part in SKIP_DIRS for part in path.parts):
            continue
        try:
            if (root / rel).stat().st_size > MAX_FILE_BYTES:
                continue
        except OSError:
            continue
        files.append(path.as_posix())
        if len(files) >= MAX_FILES:
            break
    return sorted(files)


def _git_files(root: Path) -> list[str] | None:
    if not (root / ".git").exists():
        return None
    try:
        done = subprocess.run(["git", "ls-files", "-z"], cwd=root, capture_output=True, timeout=20, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return [name for name in done.stdout.decode("utf-8", errors="replace").split("\0") if name]


def _walk(root: Path) -> list[str]:
    found = []
    for directory, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".")]
        for name in names:
            found.append(os.path.relpath(os.path.join(directory, name), root))
            if len(found) >= MAX_FILES * 3:
                return found
    return found
