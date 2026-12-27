"""El eslabón que faltaba: corpora/*.md -> .spore, reproducible y con caché.

Hasta hoy los artefactos .spore se compilaron a mano, uno por uno, y quedaron
atados a un modelo base sin registro de cuál. Este script cierra ese hueco:

- compila cada corpus contra el modelo base que se le indique;
- cachea por content-hash: si el corpus no cambió y el artefacto para ese modelo
  ya existe, no recompila (la regla de misMEM 0.2.0 aplicada acá);
- nombra el artefacto por dominio Y modelo, porque un .spore es un binario por
  arquitectura: `<dominio>_<slug-del-modelo>.spore`;
- escribe un manifiesto con el SHA-256 de corpus y artefacto — la regla del
  kernel: verificar por hash, nunca por nombre.

Uso:
    python scripts/build_spores.py --model Qwen/Qwen2.5-Coder-1.5B-Instruct \\
        --parasitcortex "/ruta/ParasitCortex" [--only uv,polars] [--dry-run]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
CORPORA = REPO / "corpora"


def model_slug(model: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", model.split("/")[-1].lower()).strip("-")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="Qwen/Qwen2.5-Coder-1.5B-Instruct")
    ap.add_argument("--parasitcortex", required=True, type=Path)
    ap.add_argument("--out-dir", type=Path, default=None,
                    help="default: <parasitcortex>/data/knowledge_injection")
    ap.add_argument("--only", default=None, help="lista de dominios separada por comas")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    out_dir = a.out_dir or (a.parasitcortex / "data" / "knowledge_injection")
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "build_manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    slug = model_slug(a.model)
    python = a.parasitcortex / ".venv" / "bin" / "python"
    compiler = a.parasitcortex / "scripts" / "knowledge_injection" / "compile_spore.py"

    only = set(a.only.split(",")) if a.only else None
    corpora = sorted(CORPORA.glob("*_corpus.md"))
    built = skipped = failed = 0

    for corpus in corpora:
        domain = corpus.stem.replace("_corpus", "")
        if only and domain not in only:
            continue
        artifact = out_dir / f"{domain}_{slug}.spore"
        corpus_hash = sha256(corpus)
        entry = manifest.get(artifact.name)
        if entry and entry.get("corpus_sha256") == corpus_hash and artifact.exists():
            print(f"  cache  {domain:<22} (corpus sin cambios)")
            skipped += 1
            continue
        if a.dry_run:
            print(f"  BUILD  {domain:<22} -> {artifact.name}")
            built += 1
            continue

        t0 = time.time()
        r = subprocess.run(
            [str(python), str(compiler),
             "--input", str(corpus), "--model", a.model,
             "--method", "int4", "--codec", "lzma", "--run",
             "--out", str(artifact)],
            cwd=a.parasitcortex, capture_output=True, text=True)
        if r.returncode or not artifact.exists():
            failed += 1
            print(f"  FALLO  {domain:<22} rc={r.returncode}")
            # Un compilador que muere por señal/OOM puede no imprimir nada: sin
            # líneas no hay última línea que indexar. Contamos el fallo y seguimos
            # en vez de abortar con IndexError (#180).
            lines = (r.stderr or r.stdout).strip().splitlines()
            print("         " + (lines[-1][:100] if lines else "sin salida"))
            continue
        manifest[artifact.name] = {
            "domain": domain, "model": a.model,
            "corpus_sha256": corpus_hash,
            "artifact_sha256": sha256(artifact),
            "size_bytes": artifact.stat().st_size,
            "built_secs": round(time.time() - t0, 1),
        }
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
        built += 1
        print(f"  OK     {domain:<22} {artifact.stat().st_size//2**20} MB en {time.time()-t0:.0f}s")

    print(f"\nbuilt={built} cache={skipped} failed={failed}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
