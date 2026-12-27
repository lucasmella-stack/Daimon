from daimon_host.api_key import local_bootstrap_allowed


def test_local_bootstrap_requires_opt_in_and_a_loopback_peer(monkeypatch):
    monkeypatch.delenv("DAIMON_LOCAL_BOOTSTRAP", raising=False)
    assert local_bootstrap_allowed("127.0.0.1") is False

    monkeypatch.setenv("DAIMON_LOCAL_BOOTSTRAP", "1")
    assert local_bootstrap_allowed("127.0.0.1") is True
    assert local_bootstrap_allowed("::1") is True
    assert local_bootstrap_allowed("192.168.1.20") is False
    assert local_bootstrap_allowed("testclient") is False
