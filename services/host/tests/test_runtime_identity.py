import os

from daimon_host import runtime_identity as ri


def test_hash_cache_invalidates_when_weights_change_with_same_size_and_mtime(tmp_path, monkeypatch):
    monkeypatch.setattr(ri, "DAIMON_RUNTIME", tmp_path / "runtime")
    model = tmp_path / "weights.gguf"
    model.write_bytes(b"old-weights")
    stat = model.stat()
    first = ri.file_digest(model)
    ri._digest.cache_clear()  # Simulate a new host process using the disk cache.
    assert ri.file_digest(model) == first
    model.write_bytes(b"new-weights")
    os.utime(model, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert ri.file_digest(model) != first


def test_remote_runtime_cannot_certify_local_state():
    assert ri.runtime_identity("https://example.com/v1") is None


def test_worker_count_can_change_but_weights_and_cache_options_cannot():
    base = {"weights": "a", "launch": ["--threads", "6", "-ctk", "q8_0"]}
    other = {"weights": "a", "launch": ["--threads", "10", "-ctk", "q8_0"]}
    assert ri.normalized_identity(base) == ri.normalized_identity(other)
    other["weights"] = "b"
    assert ri.normalized_identity(base) != ri.normalized_identity(other)
    assert ri.normalized_identity({}) != ri.normalized_identity(base)
