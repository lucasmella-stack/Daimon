from __future__ import annotations

import importlib.util
import os
import sys
from pathlib import Path

import pytest


def _load_setup_module():
    script = Path(__file__).resolve().parents[3] / "scripts" / "setup-workbench.py"
    spec = importlib.util.spec_from_file_location("setup_workbench", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _monkeygrab_checkout(parent: Path, name: str = "localOllamaRAG") -> Path:
    root = parent / name
    (root / "rag" / "headless").mkdir(parents=True)
    (root / "rag" / "headless" / "__main__.py").write_text("# headless\n")
    return root


def test_imports_multiple_provider_files_without_rendering_keys(tmp_path):
    module = _load_setup_module()
    openrouter_key = "sk-" + "or-v1-" + "a" * 32
    deepseek_key = "sk-" + "b" * 32
    openrouter_file = tmp_path / "openrouter.txt"
    deepseek_file = tmp_path / "deepseek.txt"
    openrouter_file.write_text(f"OpenRouter\n{openrouter_key}\n")
    deepseek_file.write_text(deepseek_key)

    updates, imported = module._credential_updates_from_files(
        [
            f"openrouter={openrouter_file}",
            f"deepseek={deepseek_file}",
        ]
    )

    assert imported == ["openrouter", "deepseek"]
    assert updates == {
        "OPENROUTER_API_KEY": openrouter_key,
        "DEEPSEEK_API_KEY": deepseek_key,
    }


def test_rejects_subscription_token_as_qwen_api_key(tmp_path):
    module = _load_setup_module()
    token_file = tmp_path / "qwen.txt"
    token_file.write_text("sk-auth.poll.code." + "x" * 64)

    with pytest.raises(ValueError, match="no valid-looking qwen API key"):
        module._credential_updates_from_files([f"qwen={token_file}"])


def test_imports_labeled_bundle_but_skips_qwen_subscription_token(tmp_path):
    module = _load_setup_module()
    deepseek_key = "sk-" + "d" * 32
    glm_key = "a" * 32 + "." + "b" * 16
    mimo_key = "sk-" + "m" * 48
    bundle = tmp_path / ".env.apis"
    bundle.write_text(
        "\n".join(
            [
                f"deepseek-apikey: {deepseek_key}",
                "qwen-apikey: sk-auth.poll.code." + "x" * 64,
                f"glm-api-key: {glm_key}",
                "glm-api-key-id: " + "a" * 32,
                f"api-key-xiaomi-mimo: {mimo_key}",
            ]
        )
    )

    updates, imported = module._credential_updates_from_bundle(bundle)

    assert imported == ["deepseek", "glm", "mimo"]
    assert updates == {
        "DEEPSEEK_API_KEY": deepseek_key,
        "ZHIPU_API_KEY": glm_key,
        "XIAOMI_API_KEY": mimo_key,
    }


def test_rejects_directory_without_headless_entry(tmp_path):
    module = _load_setup_module()
    plain = tmp_path / "not-monkeygrab"
    plain.mkdir()

    assert module._is_monkeygrab_checkout(plain) is False
    assert module._is_monkeygrab_checkout(tmp_path / "missing") is False


def test_detect_prefers_existing_valid_checkout(tmp_path, monkeypatch):
    module = _load_setup_module()
    existing = _monkeygrab_checkout(tmp_path, "mg-existing")
    override = _monkeygrab_checkout(tmp_path, "mg-env")
    monkeypatch.setenv("DAIMON_MONKEYGRAB_ROOT", str(override))

    assert module._detect_monkeygrab_root(str(existing)) == str(existing.resolve())


def test_detect_falls_back_to_env_override(tmp_path, monkeypatch):
    module = _load_setup_module()
    override = _monkeygrab_checkout(tmp_path, "mg-env")
    monkeypatch.setenv("DAIMON_MONKEYGRAB_ROOT", str(override))

    assert module._detect_monkeygrab_root("/no/existe") == str(override.resolve())


def test_detect_returns_none_without_checkout(tmp_path, monkeypatch):
    module = _load_setup_module()
    # Aislado de los checkouts reales de esta máquina: REPO y HOME apuntan
    # a un árbol vacío donde ningún candidato contiene el headless.
    monkeypatch.setattr(module, "REPO", tmp_path / "daimon")
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("DAIMON_MONKEYGRAB_ROOT", raising=False)

    assert module._detect_monkeygrab_root("") is None


# --- RAG ligero (issue #170): --rag-profile + autodetección por VRAM libre ---


def _nvidia_smi_falso(tmp_path: Path, monkeypatch, salida: str) -> None:
    bin_dir = tmp_path / "bin" / "nvidia"
    bin_dir.mkdir(parents=True)
    smi = bin_dir / "nvidia-smi"
    smi.write_text(f'#!/usr/bin/env bash\necho "{salida}"\n')
    smi.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")


def _sin_nvidia_smi(tmp_path: Path, monkeypatch) -> None:
    vacio = tmp_path / "bin-sin-gpu"
    vacio.mkdir(parents=True)
    monkeypatch.setenv("PATH", str(vacio))


def test_detecta_vram_y_sin_nvidia_smi_devuelve_none(tmp_path, monkeypatch):
    module = _load_setup_module()

    _nvidia_smi_falso(tmp_path, monkeypatch, "8188")
    assert module._detect_vram_mib() == 8188

    _sin_nvidia_smi(tmp_path, monkeypatch)
    assert module._detect_vram_mib() is None


def test_detecta_vram_consulta_la_vram_libre(tmp_path, monkeypatch):
    # La decisión es sobre la VRAM LIBRE: el modelo de chat ya se quedó su parte
    # cuando arranca el RAG. Pedir la total mide la tarjeta, no lo disponible.
    module = _load_setup_module()
    bin_dir = tmp_path / "bin" / "nvidia"
    bin_dir.mkdir(parents=True)
    args_file = tmp_path / "nvidia-args.txt"
    smi = bin_dir / "nvidia-smi"
    smi.write_text(f'#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "{args_file}"\necho "8188"\n')
    smi.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")

    assert module._detect_vram_mib() == 8188
    assert "--query-gpu=memory.free" in args_file.read_text(encoding="utf-8")


def test_sugiere_lite_con_poca_vram(tmp_path, monkeypatch):
    module = _load_setup_module()
    _nvidia_smi_falso(tmp_path, monkeypatch, "4096")

    perfil, motivo = module._suggest_rag_profile()

    assert perfil == "lite"
    assert "4096" in motivo
    assert "libre" in motivo


def test_sugiere_standard_con_vram_suficiente(tmp_path, monkeypatch):
    module = _load_setup_module()
    _nvidia_smi_falso(tmp_path, monkeypatch, "8188")

    perfil, motivo = module._suggest_rag_profile()

    assert perfil == "standard"
    assert "8188" in motivo
    assert "libre" in motivo


def test_sin_nvidia_smi_sugiere_lite(tmp_path, monkeypatch):
    module = _load_setup_module()
    _sin_nvidia_smi(tmp_path, monkeypatch)

    perfil, motivo = module._suggest_rag_profile()

    assert perfil == "lite"
    assert "nvidia-smi" in motivo


def test_el_perfil_explicito_gana_a_la_autodeteccion(tmp_path, monkeypatch):
    module = _load_setup_module()
    # La GPU diría "lite"; el --rag-profile explícito manda.
    _nvidia_smi_falso(tmp_path, monkeypatch, "4096")

    perfil, motivo = module._resolve_rag_profile("standard", None)

    assert perfil == "standard"
    assert "--rag-profile" in motivo


def test_lo_que_ya_esta_en_el_env_gana_a_la_autodeteccion(tmp_path, monkeypatch):
    module = _load_setup_module()
    _nvidia_smi_falso(tmp_path, monkeypatch, "4096")

    perfil, motivo = module._resolve_rag_profile(None, "standard")

    assert perfil == "standard"
    assert ".env" in motivo


def test_sin_eleccion_previa_decide_la_vram(tmp_path, monkeypatch):
    module = _load_setup_module()
    _nvidia_smi_falso(tmp_path, monkeypatch, "4096")

    perfil, _ = module._resolve_rag_profile(None, None)

    assert perfil == "lite"


def _correr_main(tmp_path, monkeypatch, argv, *, env_inicial: str = ""):
    """Corre main() contra un .env de mentira y devuelve los valores escritos."""
    module = _load_setup_module()
    host_env = tmp_path / "host.env"
    if env_inicial:
        host_env.write_text(env_inicial, encoding="utf-8")
    shell_env = tmp_path / "shell.env"
    monkeypatch.setattr(module, "HOST_ENV", host_env)
    monkeypatch.setattr(module, "SHELL_ENV", shell_env)
    monkeypatch.setattr(module, "_choose_host_port", lambda existing: 8080)
    monkeypatch.setattr(module, "_cloud_selection", lambda *a, **k: (None, {}))
    monkeypatch.setattr(module, "_detect_monkeygrab_root", lambda value: None)
    monkeypatch.setattr(sys, "argv", ["setup-workbench.py", *argv])

    assert module.main() == 0
    return module._read_values(host_env)


def test_main_guarda_un_perfil_pedido_a_mano_sin_tocar_el_reranker(tmp_path, monkeypatch):
    valores = _correr_main(tmp_path, monkeypatch, ["--no-prompt", "--rag-profile", "lite"])

    assert valores["DAIMON_RAG_PROFILE"] == "lite"
    # El reranker lo apaga el checkout rag-lite, no el .env de Daimon.
    assert "USAR_RERANKER" not in valores


def test_main_no_guarda_el_perfil_detectado_por_vram(tmp_path, monkeypatch):
    _nvidia_smi_falso(tmp_path, monkeypatch, "4096\n")

    valores = _correr_main(tmp_path, monkeypatch, ["--no-prompt"])

    # El lanzador lo deduce en cada arranque; guardarlo lo congelaría.
    assert "DAIMON_RAG_PROFILE" not in valores


def test_main_standard_no_toca_el_reranker(tmp_path, monkeypatch):
    valores = _correr_main(tmp_path, monkeypatch, ["--no-prompt", "--rag-profile", "standard"])

    assert valores["DAIMON_RAG_PROFILE"] == "standard"
    assert "USAR_RERANKER" not in valores


def test_main_respeta_lo_que_ya_estaba_en_el_env(tmp_path, monkeypatch):
    valores = _correr_main(
        tmp_path,
        monkeypatch,
        ["--no-prompt"],
        env_inicial="DAIMON_RAG_PROFILE=lite\nUSAR_RERANKER=True\n",
    )

    assert valores["DAIMON_RAG_PROFILE"] == "lite"
    assert valores["USAR_RERANKER"] == "True", "un valor explícito no se pisa"


def _configured(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, previous: str = "") -> dict[str, str]:
    """Corre el instalador de verdad sobre una carpeta vacía y devuelve el `.env` que deja."""
    module = _load_setup_module()
    host_env = tmp_path / "host.env"
    if previous:
        host_env.write_text(previous)
    monkeypatch.setattr(module, "HOST_ENV", host_env)
    monkeypatch.setattr(module, "SHELL_ENV", tmp_path / "shell.env")
    # Ni los puertos ni las claves ni las carpetas de esta máquina cambian lo que se comprueba.
    monkeypatch.setattr(module, "_choose_host_port", lambda existing: 8180)
    monkeypatch.setattr(module, "_cloud_selection", lambda *a, **k: (None, {}))
    monkeypatch.setattr(module, "_detect_monkeygrab_root", lambda value: None)
    monkeypatch.setattr(sys, "argv", ["setup-workbench.py", "--no-prompt"])
    for name in ("DAIMON_MISMEM_URL", "DAIMON_MISMEM_AUTH", "DAIMON_REQUIRE_MISMEM"):
        monkeypatch.delenv(name, raising=False)
    assert module.main() == 0
    return module._read_values(host_env)


def test_a_machine_without_mismem_can_start(tmp_path, monkeypatch):
    from daimon_host.server import check_memory_at_boot

    monkeypatch.setenv("DAIMON_REQUIRE_MISMEM", "")
    env = _configured(tmp_path, monkeypatch)
    monkeypatch.setenv("DAIMON_REQUIRE_MISMEM", env["DAIMON_REQUIRE_MISMEM"])

    class NoMemory:
        enabled = False

    check_memory_at_boot(NoMemory())


def test_mismem_stays_required_where_it_is_configured(tmp_path, monkeypatch):
    env = _configured(tmp_path, monkeypatch, "DAIMON_MISMEM_URL=https://memoria.example.com/mcp\n")
    assert env["DAIMON_REQUIRE_MISMEM"] == "1"


def test_the_phone_is_ready_and_only_listens_on_this_machine(tmp_path, monkeypatch):
    env = _configured(tmp_path, monkeypatch)
    assert env["DAIMON_PHONE_DOOR"] == "1"
    assert env["DAIMON_PHONE_BIND"] == "127.0.0.1"


def test_a_phone_already_configured_is_left_alone(tmp_path, monkeypatch):
    env = _configured(tmp_path, monkeypatch, "DAIMON_PHONE_DOOR=0\nDAIMON_PHONE_BIND=100.64.0.10\n")
    assert (env["DAIMON_PHONE_DOOR"], env["DAIMON_PHONE_BIND"]) == ("0", "100.64.0.10")
