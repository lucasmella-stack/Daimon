"""Identify the running local engine and weights before reusing native KV.

GGUF includes the tokenizer. Process mappings identify the loaded engine, not
an unrelated binary on PATH. Unknown/remote runtimes cannot certify local KV.
"""

from __future__ import annotations

import hashlib
import json
import tempfile
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from .paths import DAIMON_RUNTIME
from .procesos import swap


@lru_cache(maxsize=256)
def _digest(path: str, size: int, mtime: int, ctime: int) -> str:
    cache_path = DAIMON_RUNTIME / "model-digests.json"
    key = json.dumps([path, size, mtime, ctime])
    try:
        cache = json.loads(cache_path.read_text())
        value = cache.get(key)
        if isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value):
            return value
    except (OSError, ValueError, AttributeError):
        cache = {}
    with open(path, "rb") as handle:
        value = hashlib.file_digest(handle, "sha256").hexdigest()
    # Avoid hashing 15 GB again in each host/compiler process. Both filesystem
    # change timestamps are part of the key; replacement/edits invalidate it.
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache[key] = value
        with tempfile.NamedTemporaryFile(mode="w", dir=cache_path.parent, delete=False) as out:
            json.dump(cache, out)
            temporary = out.name
        swap(temporary, cache_path)
    except OSError:
        pass  # The computed digest remains valid even without a disk cache.
    return value


def file_digest(path: str | Path) -> str:
    p = Path(path).resolve(strict=True)
    s = p.stat()
    return _digest(str(p), s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def normalized_identity(identity: dict) -> dict:
    """CPU worker count does not change model/KV identity.

    Normalize existing version-1 manifests too; their certified hashes are kept.
    This never gives an identity to an untagged legacy state.
    """
    result = dict(identity)
    if "launch" in result:
        args = iter(result["launch"])
        launch = []
        for arg in args:
            if arg in {"--threads", "--threads-batch"}:
                next(args, None)
            else:
                launch.append(arg)
        result["launch"] = launch
    return result


def runtime_identity(base_url: str) -> dict | None:
    try:
        base = base_url.removesuffix("/v1").rstrip("/")
        url = urlsplit(base)
        if url.hostname not in {"localhost", "127.0.0.1", "::1"}:
            return None
        response = httpx.get(base + "/props", timeout=3)
        response.raise_for_status()
        props = response.json()
        model = str(Path(props["model_path"]).resolve(strict=True))
        port = str(url.port or 80)
        processes = []
        for cmd in Path("/proc").glob("[0-9]*/cmdline"):
            try:
                args = cmd.read_bytes().decode().strip("\0").split("\0")
                if (
                    args
                    and args[0].endswith("llama-server")
                    and model in args
                    and "--port" in args
                    and args[args.index("--port") + 1] == port
                ):
                    processes.append((cmd.parent, args))
            except (OSError, UnicodeError, IndexError):
                continue
        if len(processes) != 1:
            return None
        process, args = processes[0]
        engine = {str((process / "exe").resolve(strict=True))}
        for line in (process / "maps").read_text().splitlines():
            path = line.split(maxsplit=5)[-1]
            if any(name in path for name in ("libllama", "libggml", "libmtmd")):
                engine.add(path)
        # Cache layout, RoPE and device options remain part of the identity.
        launch = args[1:]
        adapters_response = httpx.get(base + "/lora-adapters", timeout=3)
        adapters_response.raise_for_status()
        adapters = adapters_response.json()
        if not isinstance(adapters, list):
            return None
        active = [{"sha256": file_digest(a["path"]), "scale": a["scale"]} for a in adapters if a.get("scale", 0) != 0]
        return normalized_identity(
            {
                "version": 1,
                "weights_tokenizer_sha256": file_digest(model),
                "engine_sha256": sorted(file_digest(path) for path in engine),
                "build": props["build_info"],
                "launch": launch,
                "adapters": active,
                "chat_template_sha256": hashlib.sha256(props.get("chat_template", "").encode()).hexdigest(),
            }
        )
    except (OSError, ValueError, KeyError, TypeError, httpx.HTTPError):
        return None
