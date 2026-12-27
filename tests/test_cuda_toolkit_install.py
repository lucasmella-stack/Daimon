import hashlib
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "install-cuda-toolkit.sh"
SYSTEM_BASH = "/bin/bash"


def _clean_env(extra: dict) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("DAIMON_CUDA")}
    env.update(extra)
    return env


def _script_with_pinned_hashes(
    tmp_path: Path, content: bytes, *, wrong_md5: bool = False, wrong_sha256: bool = False
) -> Path:
    """Copy the real script into tmp_path, rewriting its pinned MD5/SHA-256
    constants to match `content` (or to a deliberately wrong value).

    This lets tests exercise the real verification/install code path with a
    small fake runfile instead of the 5.9 GB production one, without any
    production env-var backdoor that would weaken the check for real users.
    """
    text = SCRIPT.read_text()
    real_md5 = hashlib.md5(content).hexdigest()
    real_sha256 = hashlib.sha256(content).hexdigest()
    md5_value = "0" * 32 if wrong_md5 else real_md5
    sha_value = "0" * 64 if wrong_sha256 else real_sha256

    text, n_md5 = re.subn(r'RUNFILE_MD5="[0-9a-f]+"', f'RUNFILE_MD5="{md5_value}"', text)
    text, n_sha = re.subn(r'RUNFILE_SHA256="[0-9a-f]+"', f'RUNFILE_SHA256="{sha_value}"', text)
    assert n_md5 == 1, "no se pudo ubicar RUNFILE_MD5 en el script"
    assert n_sha == 1, "no se pudo ubicar RUNFILE_SHA256 en el script"

    dest = tmp_path / "install-cuda-toolkit.sh"
    dest.write_text(text)
    return dest


def test_md5_mismatch_aborts_and_deletes_corrupt_file(tmp_path):
    content = b"pretend this is the makeself installer"
    fake_runfile = tmp_path / "fake_cuda.run"
    fake_runfile.write_bytes(content)
    script_copy = _script_with_pinned_hashes(tmp_path, content, wrong_md5=True)

    fake_home = tmp_path / "home"
    fake_home.mkdir()
    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_RUNFILE": str(fake_runfile),
            "DAIMON_CUDA_HOME": str(fake_home / "cuda"),
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(script_copy)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode != 0
    assert "MD5" in result.stdout + result.stderr
    assert not fake_runfile.exists()


def test_sha256_mismatch_aborts_and_deletes_corrupt_file(tmp_path):
    content = b"pretend this is the makeself installer"
    fake_runfile = tmp_path / "fake_cuda.run"
    fake_runfile.write_bytes(content)
    # MD5 correct (so this actually isolates the SHA-256 check), SHA-256 wrong.
    script_copy = _script_with_pinned_hashes(tmp_path, content, wrong_sha256=True)

    fake_home = tmp_path / "home"
    fake_home.mkdir()
    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_RUNFILE": str(fake_runfile),
            "DAIMON_CUDA_HOME": str(fake_home / "cuda"),
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(script_copy)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode != 0
    assert "SHA-256" in result.stdout + result.stderr
    assert not fake_runfile.exists()


def test_nvcc_already_present_skips_install_without_downloading_or_installing(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    cuda_home = fake_home / "cuda"
    (cuda_home / "bin").mkdir(parents=True)
    nvcc_spy = cuda_home / "bin" / "nvcc"
    nvcc_spy.write_text(
        "#!/usr/bin/env bash\n"
        'echo "nvcc: NVIDIA (R) Cuda compiler driver"\n'
        'echo "Cuda compilation tools, release 12.9, V12.9.86"\n'
    )
    nvcc_spy.chmod(0o755)

    # If the idempotency guard regresses, the script would fall through to a
    # download (curl) and/or an install (running $RUNFILE_PATH). Both are
    # wired to fail loudly / leave evidence so the regression is caught
    # instead of silently downloading multiple GB into a real HOME.
    spy_dir = tmp_path / "spybin"
    spy_dir.mkdir()
    curl_marker = tmp_path / "curl_was_called"
    curl_spy = spy_dir / "curl"
    curl_spy.write_text(
        "#!/usr/bin/env bash\n"
        f'touch "{curl_marker}"\n'
        'echo "CURL SPY: no deberia haberse invocado curl" >&2\n'
        "exit 1\n"
    )
    curl_spy.chmod(0o755)

    runfile_marker = tmp_path / "runfile_was_executed"
    fake_runfile = tmp_path / "fake_cuda.run"
    fake_runfile.write_text(f'#!/usr/bin/env bash\ntouch "{runfile_marker}"\n')
    fake_runfile.chmod(0o755)

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_HOME": str(cuda_home),
            "DAIMON_CUDA_RUNFILE": str(fake_runfile),
            "PATH": f"{spy_dir}:{os.environ['PATH']}",
        }
    )
    result = subprocess.run(
        [SYSTEM_BASH, str(SCRIPT)], env=env, capture_output=True, text=True, check=False
    )

    assert result.returncode == 0
    assert not curl_marker.exists(), "curl no deberia haberse invocado (nvcc ya estaba presente)"
    assert not runfile_marker.exists(), "el runfile no deberia haberse ejecutado (nvcc ya estaba presente)"


def test_installer_invoked_with_tmpdir_and_nox11(tmp_path):
    fake_home = tmp_path / "home"
    fake_home.mkdir()
    fake_runfile = tmp_path / "fake_cuda.run"
    fake_runfile.write_bytes(b"pretend this is the makeself installer")
    script_copy = _script_with_pinned_hashes(tmp_path, fake_runfile.read_bytes())

    # A "bash" spy earlier in PATH than the real one: the script invokes the
    # runfile via a bare `bash "$RUNFILE_PATH" ...`, which this intercepts
    # and records to argv_log instead of actually running the fake runfile.
    spy_dir = tmp_path / "spybin"
    spy_dir.mkdir()
    bash_spy = spy_dir / "bash"
    argv_log = tmp_path / "argv.log"
    bash_spy.write_text(f'#!/usr/bin/env {SYSTEM_BASH}\nprintf "%s\\n" "$@" > {argv_log}\n')
    bash_spy.chmod(0o755)

    env = _clean_env(
        {
            "HOME": str(fake_home),
            "DAIMON_CUDA_RUNFILE": str(fake_runfile),
            "DAIMON_CUDA_HOME": str(fake_home / "cuda"),
            "PATH": f"{spy_dir}:{os.environ['PATH']}",
        }
    )
    # The outer invocation uses the real system bash directly (not resolved
    # through PATH) so the spy only intercepts the *inner* installer call.
    subprocess.run(
        [SYSTEM_BASH, str(script_copy)], env=env, capture_output=True, text=True, check=False
    )

    assert argv_log.exists(), "el spy de bash nunca fue invocado con el runfile"
    argv = argv_log.read_text().splitlines()

    tmpdir_args = [a for a in argv if a.startswith("--tmpdir=")]
    assert tmpdir_args, f"faltó --tmpdir en la invocación del instalador: {argv}"
    tmpdir_value = tmpdir_args[0].split("=", 1)[1]
    assert tmpdir_value == str(fake_home / ".cache" / "daimon" / "tmp")

    assert "--nox11" in argv, f"faltó --nox11 en la invocación del instalador: {argv}"
