#!/usr/bin/env python3
"""Configure a secure, collision-free Daimon Workbench installation.

The generated host ``.env`` is git-ignored and mode 0600. Secrets are never
printed; the short fingerprint is only for checking that two processes loaded
the same internal key. Cloud credentials are read from an existing environment
variable or, in an interactive terminal, with ``getpass``.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import os
import re
import secrets
import socket
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
HOST_ENV = REPO / "services" / "host" / ".env"
SHELL_ENV = REPO / "apps" / "shell" / ".env.local"

#: El móvil listo para usarse desde el QR. La puerta escucha sólo en esta máquina: nada queda abierto en la red, y
#: el teléfono llega por el relevo, cifrado de punta a punta. La PC no se conecta al relevo hasta pedir el primer QR.
PHONE_DEFAULTS = {
    "DAIMON_PHONE_DOOR": "1",
    "DAIMON_PHONE_BIND": "127.0.0.1",
    "DAIMON_RELAY_URL": "wss://relevo.daimon.soy/v1/relay/pc",
}

PROVIDERS: dict[str, dict[str, str]] = {
    "openrouter": {
        "id": "openrouter",
        "key_env": "OPENROUTER_API_KEY",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "anthropic/claude-sonnet-4.6",
        "max_tokens_param": "max_tokens",
    },
    "openai": {
        "id": "openai",
        "key_env": "OPENAI_API_KEY",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-5.4-mini",
        "max_tokens_param": "max_completion_tokens",
    },
    "qwen": {
        "id": "dashscope",
        "key_env": "DASHSCOPE_API_KEY",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "base_url_env": "DASHSCOPE_BASE_URL",
        "model": "qwen3.7-max",
        "model_env": "DASHSCOPE_MODEL",
        "max_tokens_param": "max_tokens",
    },
    "deepseek": {
        "id": "deepseek",
        "key_env": "DEEPSEEK_API_KEY",
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-v4-pro",
        "max_tokens_param": "max_tokens",
    },
    "glm": {
        "id": "zhipu",
        "key_env": "ZHIPU_API_KEY",
        "alternate_key_env": "ZAI_API_KEY",
        "base_url": "https://api.z.ai/api/paas/v4",
        "model": "glm-5.1",
        "max_tokens_param": "max_tokens",
    },
    "mimo": {
        "id": "xiaomi",
        "key_env": "XIAOMI_API_KEY",
        "alternate_key_env": "MIMO_API_KEY",
        "base_url": "https://api.xiaomimimo.com/v1",
        "model": "mimo-v2.5-pro",
        "max_tokens_param": "max_completion_tokens",
    },
}

_KEY_PATTERNS: dict[str, re.Pattern[str]] = {
    "openrouter": re.compile(r"\bsk-or-v1-[A-Za-z0-9_-]{20,}"),
    "openai": re.compile(r"\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{20,}"),
    "deepseek": re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"),
    "qwen": re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"),
    "glm": re.compile(r"\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}"),
    "mimo": re.compile(r"\b(?:tp|sk)-[A-Za-z0-9_-]{20,}"),
}

_BUNDLE_LABELS = {
    "deepseek-apikey": "deepseek",
    "qwen-apikey": "qwen",
    "glm-api-key": "glm",
    "api-key-xiaomi-mimo": "mimo",
}


def _read_values(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def _write_values(path: Path, updates: dict[str, str], heading: str) -> None:
    lines = (
        path.read_text(encoding="utf-8").splitlines() if path.exists() else [heading]
    )
    seen: set[str] = set()
    rendered: list[str] = []
    for raw in lines:
        stripped = raw.strip()
        key = stripped.split("=", 1)[0].strip() if "=" in stripped else ""
        if key in updates and not stripped.startswith("#"):
            rendered.append(f"{key}={updates[key]}")
            seen.add(key)
        else:
            rendered.append(raw)
    if rendered and rendered[-1]:
        rendered.append("")
    for key, value in updates.items():
        if key not in seen:
            rendered.append(f"{key}={value}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text("\n".join(rendered).rstrip() + "\n", encoding="utf-8")
    if os.name != "nt":
        temporary.chmod(0o600)
    temporary.replace(path)


def _remove_values(path: Path, keys: set[str]) -> None:
    if not path.exists() or not keys:
        return
    rendered: list[str] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        stripped = raw.strip()
        key = stripped.split("=", 1)[0].strip() if "=" in stripped else ""
        if key in keys and not stripped.startswith("#"):
            continue
        rendered.append(raw)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text("\n".join(rendered).rstrip() + "\n", encoding="utf-8")
    if os.name != "nt":
        temporary.chmod(0o600)
    temporary.replace(path)


def _is_monkeygrab_checkout(path: Path) -> bool:
    """Whether `path` looks like a MonkeyGrab checkout serving `rag.headless`.

    The Daimon launcher runs `$ROOT/.venv/bin/python -m rag.headless`, so the
    package entry point is the check, not the `.venv` (which the checkout's
    own setup creates later).
    """
    try:
        root = path.expanduser()
    except RuntimeError:
        return False
    return (root / "rag" / "headless" / "__main__.py").is_file() or (
        root / "rag" / "headless.py"
    ).is_file()


def _detect_monkeygrab_root(existing_value: str) -> str | None:
    """Find the MonkeyGrab checkout for `DAIMON_MONKEYGRAB_ROOT` (spec §4.6).

    Order: the value already in `.env`, the explicit environment override,
    then sibling/common layouts. Returns the resolved path of the first
    candidate that holds the headless entry point, else None.
    """
    candidates: list[Path] = []
    for raw in (existing_value.strip(), os.environ.get("DAIMON_MONKEYGRAB_ROOT", "").strip()):
        if raw:
            candidates.append(Path(raw).expanduser())
    candidates += [
        REPO.parent / "localOllamaRAG",
        REPO.parent.parent / "personal" / "localOllamaRAG",
        REPO.parent.parent / "forks" / "localOllamaRAG",
        Path.home() / "dev" / "personal" / "localOllamaRAG",
        Path.home() / "dev" / "forks" / "localOllamaRAG",
    ]
    seen: set[str] = set()
    for candidate in candidates:
        key = os.path.normcase(str(candidate))
        if key in seen:
            continue
        seen.add(key)
        try:
            if _is_monkeygrab_checkout(candidate):
                return str(candidate.resolve())
        except OSError:
            continue
    return None


def _port_available(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def _choose_host_port(existing: dict[str, str]) -> int:
    configured = existing.get("DAIMON_HOST_PORT")
    if configured:
        try:
            return int(configured)
        except ValueError:
            pass
    for candidate in (8180, 8280, 8380, 8080):
        if _port_available(candidate):
            return candidate
    raise RuntimeError(
        "no free Daimon front-door port found (tried 8180/8280/8380/8080)"
    )


def _credential_updates_from_files(
    specs: list[str],
) -> tuple[dict[str, str], list[str]]:
    """Read ``provider=/path`` specs without ever rendering secret values."""
    updates: dict[str, str] = {}
    imported: list[str] = []
    for spec in specs:
        alias, separator, raw_path = spec.partition("=")
        alias = alias.strip().lower()
        if not separator or alias not in PROVIDERS or not raw_path.strip():
            raise ValueError("--credential-file expects provider=/absolute/path")
        path = Path(raw_path).expanduser()
        if not path.is_file():
            raise ValueError(f"credential file not found for {alias}")
        content = path.read_text(encoding="utf-8", errors="ignore")
        match = _KEY_PATTERNS[alias].search(content)
        if match is None:
            raise ValueError(
                f"no valid-looking {alias} API key found in credential file"
            )
        updates[PROVIDERS[alias]["key_env"]] = match.group(0)
        imported.append(alias)
    return updates, imported


def _credential_updates_from_bundle(path: Path) -> tuple[dict[str, str], list[str]]:
    """Import labeled official provider keys without accepting OAuth tokens."""
    if not path.is_file():
        raise ValueError("credential bundle not found")
    updates: dict[str, str] = {}
    imported: list[str] = []
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        label, separator, candidate = raw.partition(":")
        alias = _BUNDLE_LABELS.get(label.strip().lower())
        if not separator or alias is None:
            continue
        candidate = candidate.strip().strip('"').strip("'")
        if _KEY_PATTERNS[alias].fullmatch(candidate) is None:
            continue
        updates[PROVIDERS[alias]["key_env"]] = candidate
        imported.append(alias)
    return updates, imported


def _cloud_selection(
    requested: str,
    existing: dict[str, str],
    credential_values: dict[str, str],
    *,
    allow_prompt: bool,
) -> tuple[str | None, dict[str, str]]:
    if requested == "auto" and existing.get("DAIMON_CLOUD_API_KEY"):
        return "preserved", {}
    order = list(PROVIDERS) if requested == "auto" else [requested]
    for alias in order:
        provider = PROVIDERS[alias]
        key = credential_values.get(provider["key_env"], "").strip()
        alternate = provider.get("alternate_key_env")
        if not key and alternate:
            key = credential_values.get(alternate, "").strip()
        if not key:
            continue
        base_url = os.environ.get(
            provider.get("base_url_env", ""), provider["base_url"]
        ).strip()
        model = os.environ.get(provider.get("model_env", ""), provider["model"]).strip()
        return alias, {
            "DAIMON_CLOUD_PROVIDER": provider["id"],
            "DAIMON_CLOUD_BASE_URL": base_url,
            "DAIMON_CLOUD_MODEL": model,
            "DAIMON_CLOUD_MAX_TOKENS_PARAM": provider["max_tokens_param"],
            "DAIMON_CLOUD_API_KEY": key,
        }
    if requested != "auto" and allow_prompt and sys.stdin.isatty():
        provider = PROVIDERS[requested]
        key = getpass.getpass(f"API key de {requested} (no se mostrará): ").strip()
        if key:
            base_url = os.environ.get(
                provider.get("base_url_env", ""), provider["base_url"]
            ).strip()
            model = os.environ.get(
                provider.get("model_env", ""), provider["model"]
            ).strip()
            return requested, {
                "DAIMON_CLOUD_PROVIDER": provider["id"],
                "DAIMON_CLOUD_BASE_URL": base_url,
                "DAIMON_CLOUD_MODEL": model,
                "DAIMON_CLOUD_MAX_TOKENS_PARAM": provider["max_tokens_param"],
                "DAIMON_CLOUD_API_KEY": key,
            }
    return None, {}


def _detect_vram_mib() -> int | None:
    """Free VRAM of the first NVIDIA GPU in MiB, or None if unreportable.

    Best-effort probe: no nvidia-smi, no GPU or an unparseable answer all mean
    "unknown", which the caller treats as "probably CPU" (see
    ``_suggest_rag_profile``). Free, not total: Daimon's own chat model starts
    before the RAG and keeps its share.
    """
    try:
        hecho = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    for line in hecho.stdout.splitlines():
        try:
            return int(line.strip())
        except ValueError:
            continue
    return None


# Por debajo de esto el RAG completo no entra junto al modelo de chat (issue
# #170): el embedder + el reranker se comen la VRAM y el generador hace OOM. Es
# VRAM LIBRE, no total: el modelo de chat arranca antes que el RAG y se queda su
# parte. Espeja el default de DAIMON_RAG_MIN_FREE_MIB en scripts/daimon; si uno
# cambia, el otro también.
VRAM_LITE_MAX_MIB = 6000


def _suggest_rag_profile() -> tuple[str, str]:
    """Sugiere ``lite`` o ``standard`` según la VRAM libre, con el motivo para imprimir."""
    vram = _detect_vram_mib()
    if vram is None:
        return "lite", "sin nvidia-smi ni GPU NVIDIA detectable"
    if vram < VRAM_LITE_MAX_MIB:
        return "lite", f"{vram} MiB de VRAM libre (< {VRAM_LITE_MAX_MIB})"
    return "standard", f"{vram} MiB de VRAM libre (>= {VRAM_LITE_MAX_MIB})"


def _resolve_rag_profile(requested: str | None, existing: str | None) -> tuple[str, str]:
    """Precedencia: ``--rag-profile`` explícito > valor del .env > VRAM.

    No pisamos una elección previa (reinstalar no debe cambiar el perfil que el
    operador eligió a mano) y, si no hay ninguna, adivinamos por VRAM.
    """
    if requested:
        return requested, "--rag-profile explícito"
    if existing in ("standard", "lite"):
        return existing, "ya estaba en .env"
    return _suggest_rag_profile()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--provider",
        choices=["auto", *PROVIDERS],
        default="auto",
        help="cloud provider; auto uses an existing provider environment variable",
    )
    parser.add_argument("--no-prompt", action="store_true")
    parser.add_argument(
        "--credential-file",
        action="append",
        default=[],
        metavar="PROVIDER=PATH",
        help="import a provider key from a text file without printing it; repeatable",
    )
    parser.add_argument(
        "--credential-bundle",
        type=Path,
        help="import labeled official provider keys from retro-futurist/.env.apis",
    )
    parser.add_argument(
        "--drop-provider-credential",
        action="append",
        choices=list(PROVIDERS),
        default=[],
        help="remove a previously imported provider key from the generated .env",
    )
    parser.add_argument(
        "--monkeygrab-root",
        type=Path,
        help="MonkeyGrab checkout path for DAIMON_MONKEYGRAB_ROOT (spec §4.6); "
        "defaults to auto-detection of a sibling localOllamaRAG checkout",
    )
    parser.add_argument(
        "--rag-profile",
        choices=["standard", "lite"],
        default=None,
        help="perfil del RAG de Proyectos; si no se pasa, se sugiere por VRAM "
        "libre (< 6000 MiB o sin nvidia-smi -> lite, si no -> standard)",
    )
    args = parser.parse_args()

    existing = _read_values(HOST_ENV)
    try:
        credential_updates, imported = _credential_updates_from_files(
            args.credential_file
        )
        if args.credential_bundle:
            bundled_updates, bundled_imported = _credential_updates_from_bundle(
                args.credential_bundle.expanduser()
            )
            credential_updates.update(bundled_updates)
            imported.extend(
                alias for alias in bundled_imported if alias not in imported
            )
    except ValueError as exc:
        parser.error(str(exc))
    credential_values = {**os.environ, **existing, **credential_updates}
    host_port = _choose_host_port(existing)
    internal_key = existing.get("DAIMON_API_KEY") or secrets.token_urlsafe(32)
    monkeygrab_token = existing.get("DAIMON_MONKEYGRAB_TOKEN") or secrets.token_urlsafe(32)
    if args.monkeygrab_root is not None:
        if not _is_monkeygrab_checkout(args.monkeygrab_root):
            parser.error(f"--monkeygrab-root is not a MonkeyGrab checkout: {args.monkeygrab_root}")
        monkeygrab_root = str(args.monkeygrab_root.expanduser().resolve())
    else:
        monkeygrab_root = _detect_monkeygrab_root(existing.get("DAIMON_MONKEYGRAB_ROOT", ""))
    cloud_name, cloud_updates = _cloud_selection(
        args.provider,
        existing,
        credential_values,
        allow_prompt=not args.no_prompt,
    )
    rag_profile, rag_reason = _resolve_rag_profile(
        args.rag_profile, existing.get("DAIMON_RAG_PROFILE")
    )

    # Sin un misMEM configurado, exigirlo deja al host sin arrancar. Lo que ya estaba escrito no se toca.
    has_mismem = bool(credential_values.get("DAIMON_MISMEM_URL", "").strip())
    require_mismem = existing.get("DAIMON_REQUIRE_MISMEM") or ("1" if has_mismem else "0")

    host_updates = {
        **{key: value for key, value in PHONE_DEFAULTS.items() if key not in existing},
        "DAIMON_PROFILE": "workbench",
        "DAIMON_REQUIRE_MISMEM": require_mismem,
        "DAIMON_LOCAL_BOOTSTRAP": "1",
        "DAIMON_API_KEY": internal_key,
        "DAIMON_MONKEYGRAB_TOKEN": monkeygrab_token,
        "DAIMON_MONKEYGRAB_PORT": existing.get("DAIMON_MONKEYGRAB_PORT", "5050"),
        "DAIMON_HOST_PORT": str(host_port),
        "DAIMON_HOST_BIND": "127.0.0.1",
        "DAIMON_HOST_PYTHON_PORT": existing.get("DAIMON_HOST_PYTHON_PORT", "8082"),
        "DAIMON_AGENT_WORKER_ENABLED": "1",
        "DAIMON_AGENT_WORKER_CONCURRENCY": existing.get(
            "DAIMON_AGENT_WORKER_CONCURRENCY", "2"
        ),
        **credential_updates,
        **cloud_updates,
    }
    # Solo se guarda un perfil pedido a mano. Lo detectado por VRAM no se
    # escribe: el lanzador lo vuelve a deducir en cada arranque, y un valor en
    # el .env congelaría la elección aunque cambie la GPU. El reranker y RECOMP
    # los decide el checkout de cada perfil (main o la rama rag-lite).
    if args.rag_profile:
        host_updates["DAIMON_RAG_PROFILE"] = args.rag_profile
    if monkeygrab_root:
        # Spec §4.6: the launcher boots `rag` from this checkout. Preserve an
        # already-configured valid path; detection only fills the gap so a
        # fresh clone gets Proyectos with an engine, not a bare warning.
        host_updates["DAIMON_MONKEYGRAB_ROOT"] = monkeygrab_root
    elif existing.get("DAIMON_MONKEYGRAB_ROOT"):
        host_updates["DAIMON_MONKEYGRAB_ROOT"] = existing["DAIMON_MONKEYGRAB_ROOT"]
    _remove_values(
        HOST_ENV,
        {PROVIDERS[alias]["key_env"] for alias in args.drop_provider_credential},
    )
    _write_values(HOST_ENV, host_updates, "# Generated by scripts/setup-workbench.py")
    _write_values(
        SHELL_ENV,
        {
            "VITE_DAIMON_PROFILE": "workbench",
            "VITE_DAIMON_HOST_PROXY": f"http://127.0.0.1:{host_port}",
            "VITE_HOST_URL": f"http://127.0.0.1:{host_port}",
            "VITE_DAIMON_PYTHON_URL": "http://127.0.0.1:8082",
        },
        "# Generated by scripts/setup-workbench.py (contains no secrets)",
    )

    fingerprint = hashlib.sha256(internal_key.encode()).hexdigest()[:10]
    print(
        f"[OK] profile=workbench host_port={host_port} api_key_fingerprint={fingerprint}"
    )
    if require_mismem == "1":
        print("[OK] misMEM is required and Agent Kernel persistence is configured")
    else:
        print("[OK] no misMEM configured: Daimon runs without long-term memory")
    print(f"[OK] rag profile: {rag_profile} ({rag_reason})")
    if imported:
        print(f"[OK] imported credential files: {', '.join(imported)}")
    if cloud_name:
        print(f"[OK] cloud provider: {cloud_name}")
    else:
        print(
            "[OK] no cloud provider: connect one in the app (Cerebro → Modelos), or export "
            "its API key and rerun this command"
        )
    if monkeygrab_root:
        print(f"[OK] monkeygrab root: {monkeygrab_root}")
    else:
        print(
            "[PENDING] monkeygrab root: no localOllamaRAG checkout found; "
            "export DAIMON_MONKEYGRAB_ROOT or rerun with --monkeygrab-root PATH"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
