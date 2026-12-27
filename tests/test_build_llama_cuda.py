import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "build-llama-cuda.sh"


def _clean_env(extra: dict) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_")}
    env.update(extra)
    return env


def _fake_toolkit(tmp_path: Path) -> Path:
    cuda_home = tmp_path / "cuda"
    (cuda_home / "bin").mkdir(parents=True)
    (cuda_home / "hostcc" / "bindir").mkdir(parents=True)
    nvcc = cuda_home / "bin" / "nvcc"
    nvcc.write_text("#!/usr/bin/env bash\ntrue\n")
    nvcc.chmod(0o755)
    hostcxx = cuda_home / "hostcc" / "bindir" / "g++"
    hostcxx.write_text("#!/usr/bin/env bash\ntrue\n")
    hostcxx.chmod(0o755)
    return cuda_home


def _cmake_spy(tmp_path: Path, argv_log: Path, tmpdir_log: Path | None = None) -> Path:
    spy = tmp_path / "cmake"
    tmpdir_line = f'printf "%s\\n" "$TMPDIR" >> "{tmpdir_log}"\n' if tmpdir_log is not None else ""
    spy.write_text(
        f'#!/usr/bin/env bash\nprintf "%s\\n" "$@" >> "{argv_log}"\nprintf -- "--\\n" >> "{argv_log}"\n{tmpdir_line}'
    )
    spy.chmod(0o755)
    return spy


def test_configures_and_builds_build_cuda_with_exact_flags(tmp_path):
    cuda_home = _fake_toolkit(tmp_path)
    llama_src = tmp_path / "llama.cpp"
    llama_src.mkdir()
    argv_log = tmp_path / "argv.log"
    tmpdir_log = tmp_path / "tmpdir.log"
    cmake_spy = _cmake_spy(tmp_path, argv_log, tmpdir_log)

    home = tmp_path / "home"
    env = _clean_env(
        {
            "HOME": str(home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "DAIMON_LLAMA_SRC": str(llama_src),
            "DAIMON_CMAKE": str(cmake_spy),
            "CARGO_BUILD_JOBS": "4",
        }
    )
    home.mkdir()

    result = subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stdout + result.stderr

    # Reviewer minor finding: /tmp en esta máquina es tmpfs (RAM) — cualquier
    # compilación de este tamaño tiene que forzar su TMPDIR a disco real, nunca
    # heredar un /tmp de quien invoca. El spy de cmake vio el TMPDIR real.
    seen_tmpdirs = tmpdir_log.read_text().splitlines()
    assert seen_tmpdirs, "el spy de cmake no vio ningún TMPDIR"
    for seen in seen_tmpdirs:
        assert seen.startswith(str(home / ".cache/daimon")), seen

    invocations = argv_log.read_text().strip("\n").split("--\n")
    invocations = [inv.splitlines() for inv in invocations if inv.strip()]
    assert len(invocations) == 2, invocations

    configure, build = invocations

    assert configure[0] == "-B"
    assert configure[1] == "build-cuda"
    assert "-DGGML_CUDA=ON" in configure
    assert "-DCMAKE_CUDA_ARCHITECTURES=75" in configure
    assert "-DGGML_NATIVE=ON" in configure
    assert "-DCMAKE_BUILD_TYPE=Release" in configure
    assert f"-DCMAKE_CUDA_COMPILER={cuda_home}/bin/nvcc" in configure
    assert f"-DCMAKE_CUDA_HOST_COMPILER={cuda_home}/hostcc/bindir/g++" in configure
    assert f"-DCMAKE_BUILD_RPATH={cuda_home}/lib64" in configure
    assert f"-DCMAKE_INSTALL_RPATH={cuda_home}/lib64" in configure
    assert "-DLLAMA_CURL=OFF" in configure
    assert "build" not in configure  # nunca el build CPU

    assert build[0] == "--build"
    assert build[1] == "build-cuda"
    assert build != ["--build", "build"]
    assert "-j" in build
    assert build[build.index("-j") + 1] == "4"
    assert "--target" in build
    assert "llama-server" in build
    assert "llama-cli" in build


def test_missing_host_compiler_aborts_without_falling_back_to_system_gcc(tmp_path):
    cuda_home = tmp_path / "cuda"
    (cuda_home / "bin").mkdir(parents=True)
    nvcc = cuda_home / "bin" / "nvcc"
    nvcc.write_text("#!/usr/bin/env bash\ntrue\n")
    nvcc.chmod(0o755)
    # No hostcc/bindir/g++ a propósito.

    llama_src = tmp_path / "llama.cpp"
    llama_src.mkdir()
    argv_log = tmp_path / "argv.log"
    cmake_spy = _cmake_spy(tmp_path, argv_log)

    env = _clean_env(
        {
            "HOME": str(tmp_path / "home"),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "DAIMON_LLAMA_SRC": str(llama_src),
            "DAIMON_CMAKE": str(cmake_spy),
        }
    )
    (tmp_path / "home").mkdir()

    result = subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True, check=False)
    assert result.returncode != 0
    assert "install-cuda-hostcc.sh" in result.stdout + result.stderr
    assert not argv_log.exists(), "cmake nunca debería invocarse sin host compiler"


def test_missing_nvcc_aborts_and_points_to_installer(tmp_path):
    cuda_home = tmp_path / "cuda"
    cuda_home.mkdir()
    llama_src = tmp_path / "llama.cpp"
    llama_src.mkdir()
    argv_log = tmp_path / "argv.log"
    cmake_spy = _cmake_spy(tmp_path, argv_log)

    env = _clean_env(
        {
            "HOME": str(tmp_path / "home"),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "DAIMON_LLAMA_SRC": str(llama_src),
            "DAIMON_CMAKE": str(cmake_spy),
        }
    )
    (tmp_path / "home").mkdir()

    result = subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True, check=False)
    assert result.returncode != 0
    assert "install-cuda-toolkit.sh" in result.stdout + result.stderr
    assert not argv_log.exists()
