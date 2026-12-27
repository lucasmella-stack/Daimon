"""Regenera el [knowledge] del roster de host-rs desde los corpora del banco.

Los spore.toml de services/host-rs/spores/public/ tenian machetes manuales de
~1-2KB sin bench. Los corpora de corpora/*.md son los MISMOS textos que el
examen de 3 brazos del banco valido (brazo RAG = 94% sobre 270 preguntas), asi
que el chat diario pasa a inyectar conocimiento verificado, no artesanal.

Reglas:
  - Solo se toca [knowledge].content; manifest/routing (keywords curados) se
    preservan tal cual.
  - Dominios del banco sin toml (ssh, idott, daimon) se crean con keywords
    propios.
  - Cap de contenido: 6000 chars (~1.5k tokens) — daimon-r sirve con ctx 4096 y
    la inyeccion convive con historial + memoria. El corpus completo sin costo
    de contexto es trabajo del sidecar KV (pendiente).
  - Los tomls de dominios SIN corpus en el banco (nextjs, webgen, zod, etc.) no
    se tocan.

Uso:
    python scripts/build_knowledge_roster.py [--dry-run]
"""
from __future__ import annotations

import argparse
import re
import tomllib
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CORPORA = REPO / "corpora"
ROSTER = REPO / "services" / "host-rs" / "spores" / "public"
CAP = 6000

# keywords para dominios del banco que hoy no estan en el roster
NEW_DOMAINS: dict[str, dict] = {
    "ssh": {
        "domain": "tooling/ssh",
        "keywords": ["ssh", "sshd", "ssh-keygen", "scp", "sftp", "known_hosts",
                     "tunel ssh", "tunnel", "port forwarding", "authorized_keys"],
    },
    "idott": {
        "domain": "apps/idott",
        "keywords": ["idott", "itag", "i-tag", "rastreador bluetooth", "d-harband",
                     "harband", "tracker ble"],
    },
    # git ya tiene un spore determinístico (fixture del trie, no se toca): el manual
    # va en un spore de conocimiento aparte con el corpus de git. Sin esto ninguna
    # pregunta de git recibía el manual (medido el 16/10).
    "git_manual": {
        "domain": "code/git/manual",
        "corpus": "git",
        "keywords": ["git", "commit", "commits", "diff", "branch", "rama", "stage", "merge",
                     "rebase", "push", "pull", "stash", "checkout", "reset", "cherry-pick"],
    },
    # Tanda del 18/11/2026: herramientas de uso diario que no tenían módulo. Cada dato del corpus
    # está verificado contra la herramienta instalada (`--help`, `config`), no escrito de memoria.
    "ruff": {
        "domain": "tooling/python/ruff",
        "keywords": ["ruff", "ruff check", "ruff format", "noqa", "linter de python", "lint python",
                     "formatear python", "ruff.toml"],
    },
    "tauri": {
        "domain": "tooling/desktop/tauri",
        "keywords": ["tauri", "tauri dev", "tauri build", "tauri.conf.json", "src-tauri", "tauri::command",
                     "generate_handler", "capabilities de tauri"],
    },
    "llamacpp": {
        "domain": "tooling/llm/llamacpp",
        "keywords": ["llama.cpp", "llama-server", "llama server", "llamacpp", "gguf", "--ctx-size", "-ngl",
                     "gpu-layers", "n-cpu-moe", "mmproj"],
    },
    "systemd": {
        "domain": "tooling/linux/systemd",
        "keywords": ["systemd", "systemctl", "systemd-run", "journalctl", "loginctl", "unit file",
                     "servicio de usuario", "MemoryMax", "daemon-reload"],
    },
    "expo": {
        "domain": "tooling/mobile/expo",
        "keywords": ["expo", "expo start", "expo install", "expo prebuild", "expo router", "expo-router",
                     "expo go", "app.json", "react native"],
    },
    # Estos cinco no están instalados en la máquina: salen de su documentación oficial (18/11/2026).
    "postgres": {
        "domain": "tooling/db/postgres",
        "keywords": ["postgres", "postgresql", "psql", "pgpass", "psqlrc", "PGHOST", "PGPORT"],
    },
    "drizzle": {
        "domain": "tooling/db/drizzle",
        # "node-postgres" y "dialect" desempatan contra el módulo de postgres cuando la pregunta
        # nombra a los dos (medido: 6 de 24 preguntas de Drizzle se iban a postgres).
        "keywords": ["drizzle", "drizzle-kit", "drizzle kit", "drizzle orm", "drizzle-orm", "drizzle.config",
                     "drizzle.config.ts", "pgTable", "node-postgres", "dialect"],
    },
    "woodpecker": {
        "domain": "tooling/ci/woodpecker",
        "keywords": ["woodpecker", "woodpecker ci", ".woodpecker", "woodpecker-cli", "from_secret"],
    },
    "cloudflare_pages": {
        "domain": "tooling/deploy/cloudflare-pages",
        "keywords": ["cloudflare pages", "wrangler", "wrangler pages", "pages deploy", "pages dev", "pages.dev"],
    },
    "runpod": {
        "domain": "tooling/cloud/runpod",
        "keywords": ["runpod", "runpodctl", "pod de runpod", "gpu pod"],
    },
    "daimon": {
        "domain": "apps/daimon",
        "keywords": ["daimon", "mismem", "host-rs", "daimon-r", "daimon-x",
                     "agent-actions", "spore", "sensei"],
    },
}


def _cap(text: str) -> str:
    text = text.strip()
    if len(text) <= CAP:
        return text
    # cortar en el ultimo salto de seccion/parrafo antes del cap, no a mitad de linea
    cut = text.rfind("\n\n", 0, CAP)
    if cut < CAP // 2:
        cut = text.rfind("\n", 0, CAP)
    return text[:cut].rstrip() + "\n(…manual recortado; corpus completo en corpora/)"


def _render_content(corpus: str) -> str:
    body = _cap(corpus)
    if "'''" in body:
        raise ValueError("el corpus contiene ''' y romperia el string literal TOML")
    # string LITERAL multilinea: TOML no procesa escapes adentro, asi los
    # backslashes de paths/regex del corpus quedan intactos
    return f"content = '''\n{body}\n'''\n"


def update_existing(toml_path: Path, corpus: str) -> str | None:
    src = toml_path.read_text(encoding="utf-8")
    if tomllib.loads(src).get("execution", {}).get("mode") != "knowledge":
        return None  # spore deterministico/otro (ej. git): fixture de ruteo, no se toca
    match = re.search(r"(?ms)^\[knowledge\]\s*\n.*\Z", src)
    if match is None:
        raise ValueError(f"{toml_path}: mode=knowledge pero sin bloque [knowledge]")
    return src[: match.start()] + "[knowledge]\n" + _render_content(corpus)


def create_new(domain: str, corpus: str) -> str:
    meta = NEW_DOMAINS[domain]
    kw = ", ".join(f'"{k}"' for k in meta["keywords"])
    return (
        f"# Knowledge spore: {domain} (generado desde corpora/ del banco verificado).\n"
        "[manifest]\n"
        f'name = "{domain}"\n'
        f'domain = "{meta["domain"]}"\n'
        'version = "0.1.0"\n'
        'visibility = "public"\n'
        "needs_neural = false\n\n"
        "[routing]\n"
        f'trie_path = "knowledge/{domain}"\n'
        f"keywords = [{kw}]\n\n"
        "[execution]\n"
        'mode = "knowledge"\n\n'
        "[knowledge]\n" + _render_content(corpus)
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    updated, created, skipped = [], [], []
    for corpus_path in sorted(CORPORA.glob("*_corpus.md")):
        domain = corpus_path.name.replace("_corpus.md", "")
        corpus = corpus_path.read_text(encoding="utf-8")
        toml_path = ROSTER / domain / "spore.toml"
        if toml_path.exists():
            out = update_existing(toml_path, corpus)
            if out is None:
                skipped.append(f"{domain} (no-knowledge)")
                continue
            updated.append(domain)
        elif domain in NEW_DOMAINS:
            out = create_new(domain, corpus)
            created.append(domain)
        else:
            skipped.append(domain)
            continue
        tomllib.loads(out)  # valida ANTES de escribir: un toml roto tumba el roster
        if not args.dry_run:
            toml_path.parent.mkdir(parents=True, exist_ok=True)
            toml_path.write_text(out, encoding="utf-8")

    # Dominios cuyo corpus lleva otro nombre (ej. git_manual <- git_corpus.md).
    for domain, meta in NEW_DOMAINS.items():
        source = meta.get("corpus")
        if not source:
            continue
        corpus = (CORPORA / f"{source}_corpus.md").read_text(encoding="utf-8")
        toml_path = ROSTER / domain / "spore.toml"
        out = update_existing(toml_path, corpus) if toml_path.exists() else create_new(domain, corpus)
        (updated if toml_path.exists() else created).append(domain)
        tomllib.loads(out)
        if not args.dry_run:
            toml_path.parent.mkdir(parents=True, exist_ok=True)
            toml_path.write_text(out, encoding="utf-8")

    print(f"actualizados ({len(updated)}): {', '.join(updated)}")
    print(f"creados ({len(created)}): {', '.join(created)}")
    if skipped:
        print(f"sin toml ni keywords definidos, saltados: {', '.join(skipped)}")


if __name__ == "__main__":
    main()
