import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "install-cuda-hostcc.sh"
SYSTEM_BASH = "/bin/bash"

ORIGINAL_MATH_HEADER = """#ifndef HEADER_FIXTURE
#define HEADER_FIXTURE
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ double                 rsqrt(double x);
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ float                  rsqrtf(float x);
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ double                 sinpi(double x);
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ float                  sinpif(float x);
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ double                 cospi(double x);
extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ float                  cospif(float x);
#endif
"""

# A spy dpkg that "extracts" a fake gcc-12/g++-12 (spy binaries) into $3
# whenever it sees `dpkg -x <deb> <dest>`, regardless of the .deb's real
# content — the fake .deb files created by the apt-get spy are empty.
_DPKG_SPY = """#!/usr/bin/env bash
echo "$@" >> "$DPKG_LOG"
if [[ "$1" == "-x" ]]; then
    dest="$3"
    mkdir -p "$dest/usr/bin"
    cat > "$dest/usr/bin/gcc-12" <<'INNER'
#!/usr/bin/env bash
echo "gcc-12 (spy) 12.9.9"
INNER
    chmod +x "$dest/usr/bin/gcc-12"
    cp "$dest/usr/bin/gcc-12" "$dest/usr/bin/g++-12"
fi
"""

_APT_GET_SPY = """#!/usr/bin/env bash
echo "$@" >> "$APT_LOG"
if [[ "$1" == "download" ]]; then
    shift
    for pkg in "$@"; do
        touch "${pkg}_1.0_amd64.deb"
    done
fi
"""

_LOUD_FAIL_SPY = """#!/usr/bin/env bash
echo "{name} SPY: no deberia haberse invocado" >&2
touch "${{{marker_var}}}"
exit 1
"""


def _clean_env(extra: dict) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_CUDA")}
    env.update(extra)
    return env


def _write_spy(path: Path, content: str) -> None:
    path.write_text(content)
    path.chmod(0o755)


def _fixture_header(cuda_home: Path, content: str = ORIGINAL_MATH_HEADER) -> Path:
    header = cuda_home / "targets" / "x86_64-linux" / "include" / "crt" / "math_functions.h"
    header.parent.mkdir(parents=True, exist_ok=True)
    header.write_text(content)
    return header


def test_downloads_extracts_gcc12_and_patches_header_when_absent(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    cuda_home = fake_home / "cuda"
    header = _fixture_header(cuda_home)

    spy_dir = tmp_path / "spybin"
    spy_dir.mkdir()
    apt_log = tmp_path / "apt.log"
    dpkg_log = tmp_path / "dpkg.log"
    _write_spy(spy_dir / "apt-get", _APT_GET_SPY)
    _write_spy(spy_dir / "dpkg", _DPKG_SPY)

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "PATH": f"{spy_dir}:{os.environ['PATH']}",
            "APT_LOG": str(apt_log),
            "DPKG_LOG": str(dpkg_log),
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert apt_log.exists(), "apt-get nunca fue invocado"
    assert "gcc-12" in apt_log.read_text()
    assert dpkg_log.exists(), "dpkg nunca fue invocado"

    gcc = cuda_home / "hostcc" / "bindir" / "gcc"
    assert gcc.exists()
    version = subprocess.run([str(gcc), "--version"], capture_output=True, text=True, check=True)
    assert "12." in version.stdout

    patched = header.read_text()
    for name in ("rsqrt", "rsqrtf", "sinpi", "sinpif", "cospi", "cospif"):
        assert f"{name}(" in patched
    assert patched.count("noexcept") == 6

    # Reviewer minor finding: the resolved .deb versions must be logged so the
    # exact host compiler version is auditable. dpkg-deb here is the real system
    # one (not spied) reading a fake empty .deb, so it can't report a real
    # version — but it must not abort the install, and it must say something.
    assert "gcc-12" in result.stdout and "_1.0_amd64.deb" in result.stdout


def test_hostcc_and_header_already_ready_skip_download_and_patch(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    cuda_home = fake_home / "cuda"
    already_patched = ORIGINAL_MATH_HEADER
    for name, typ in (
        ("rsqrt", "double"),
        ("rsqrtf", "float"),
        ("sinpi", "double"),
        ("sinpif", "float"),
        ("cospi", "double"),
        ("cospif", "float"),
    ):
        already_patched = already_patched.replace(f"{name}({typ} x);", f"{name}({typ} x) noexcept;")
    header = _fixture_header(cuda_home, already_patched)

    bindir = cuda_home / "hostcc" / "bindir"
    bindir.mkdir(parents=True)
    _write_spy(bindir / "gcc", '#!/usr/bin/env bash\necho "gcc-12 (spy) 12.9.9"\n')

    spy_dir = tmp_path / "spybin"
    spy_dir.mkdir()
    apt_marker = tmp_path / "apt_called"
    dpkg_marker = tmp_path / "dpkg_called"
    _write_spy(spy_dir / "apt-get", _LOUD_FAIL_SPY.format(name="APT-GET", marker_var="APT_MARKER"))
    _write_spy(spy_dir / "dpkg", _LOUD_FAIL_SPY.format(name="DPKG", marker_var="DPKG_MARKER"))

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "PATH": f"{spy_dir}:{os.environ['PATH']}",
            "APT_MARKER": str(apt_marker),
            "DPKG_MARKER": str(dpkg_marker),
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert not apt_marker.exists(), "apt-get no debería haberse invocado (gcc-12 ya estaba listo)"
    assert not dpkg_marker.exists(), "dpkg no debería haberse invocado (gcc-12 ya estaba listo)"
    assert header.read_text() == already_patched, "el header ya parcheado no debería tocarse de nuevo"


def test_header_patch_is_idempotent_across_two_runs(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    cuda_home = fake_home / "cuda"
    header = _fixture_header(cuda_home)

    spy_dir = tmp_path / "spybin"
    spy_dir.mkdir()
    _write_spy(spy_dir / "apt-get", _APT_GET_SPY)
    _write_spy(spy_dir / "dpkg", _DPKG_SPY)

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "PATH": f"{spy_dir}:{os.environ['PATH']}",
            "APT_LOG": str(tmp_path / "apt.log"),
            "DPKG_LOG": str(tmp_path / "dpkg.log"),
        }
    )

    first = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )
    assert first.returncode == 0, first.stdout + first.stderr
    content_after_first = header.read_text()
    assert content_after_first.count("noexcept") == 6

    second = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )
    assert second.returncode == 0, second.stdout + second.stderr
    assert "ya parcheado" in second.stdout
    assert header.read_text() == content_after_first, "una segunda corrida no debe modificar el header"


def test_header_with_unexpected_content_errors_and_leaves_file_untouched(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    cuda_home = fake_home / "cuda"
    # Simulate a different CUDA version: cospi's declaration doesn't match
    # either the original or the already-patched pattern this script knows.
    drifted = ORIGINAL_MATH_HEADER.replace(
        "extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ double                 cospi(double x);",
        "extern __DEVICE_FUNCTIONS_DECL__ __device_builtin__ double cospi(double x, int extra_arg);",
    )
    header = _fixture_header(cuda_home, drifted)

    bindir = cuda_home / "hostcc" / "bindir"
    bindir.mkdir(parents=True)
    _write_spy(bindir / "gcc", '#!/usr/bin/env bash\necho "gcc-12 (spy) 12.9.9"\n')

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "PATH": os.environ["PATH"],
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode != 0
    assert "cospi" in result.stdout + result.stderr
    assert header.read_text() == drifted, "el script no debe tocar un header que no reconoce"
