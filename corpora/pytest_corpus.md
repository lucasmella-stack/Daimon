# pytest — Reference manual you have studied and remember

> Daily-workflow reference for the pytest framework: tests, fixtures, parametrize,
> markers, mocking. Knowledge Injection corpus for ParasitCortex against
> Qwen2.5-Coder-1.5B. Examples are exact; use them verbatim.

## Canonical facts (key = value)

- pytest.fixture_is = a function decorated with @pytest.fixture that prepares reusable data/state (with optional teardown) and is injected into a test by parameter name
- pytest.run = pytest
- pytest.run_quiet = pytest -q
- pytest.single_file = pytest tests/test_x.py
- pytest.single_test = pytest tests/test_x.py::test_name
- pytest.keyword_filter = pytest -k "expression"
- pytest.marker_filter = pytest -m slow
- pytest.stop_on_first_fail = pytest -x
- pytest.fixtures_file = conftest.py (auto-discovered, no import needed)

## Writing tests

Test files are named `test_*.py`; functions `test_*`. Use plain `assert`:

```python
def test_add():
    assert add(2, 3) == 5

def test_membership():
    assert "a" in ["a", "b"]
```

pytest rewrites `assert` to show rich failure output (the actual values), so you
do not need special assertion methods.

## Testing exceptions and warnings

```python
import pytest

def test_raises():
    with pytest.raises(ValueError):
        int("nope")

def test_raises_match():
    with pytest.raises(ValueError, match="invalid literal"):
        int("nope")

def test_approx():
    assert 0.1 + 0.2 == pytest.approx(0.3)   # float comparison
```

## Fixtures

A fixture provides setup (and teardown) and is injected by parameter name:

```python
import pytest

@pytest.fixture
def db():
    conn = connect()
    yield conn          # the value passed to tests
    conn.close()        # teardown after the test

def test_query(db):
    assert db.count() == 0
```

Scope controls how often it runs: `@pytest.fixture(scope="module")` (or
`"session"`, `"class"`, default `"function"`). Put shared fixtures in
`conftest.py` — pytest discovers them automatically, no import required.

Built-in fixtures: `tmp_path` (a `Path` to a temp dir), `monkeypatch` (patch
attrs/env), `capsys` (capture stdout/stderr), `caplog` (capture logging).

```python
def test_writes_file(tmp_path):
    f = tmp_path / "out.txt"
    f.write_text("hi")
    assert f.read_text() == "hi"

def test_env(monkeypatch):
    monkeypatch.setenv("API_KEY", "x")
    assert load_key() == "x"
```

## Parametrize

```python
import pytest

@pytest.mark.parametrize("a, b, expected", [
    (1, 1, 2),
    (2, 3, 5),
    (0, 0, 0),
])
def test_add(a, b, expected):
    assert add(a, b) == expected
```

Each tuple becomes a separate test case with its own pass/fail.

## Markers

```python
import pytest

@pytest.mark.slow
def test_big(): ...

@pytest.mark.skip(reason="not ready")
def test_wip(): ...

@pytest.mark.skipif(sys.platform == "win32", reason="posix only")
def test_posix(): ...

@pytest.mark.xfail(reason="known bug")
def test_known_bug(): ...
```

Register custom markers in `pyproject.toml`:

```toml
[tool.pytest.ini_options]
markers = ["slow: marks slow tests"]
testpaths = ["tests"]
```

Run a subset: `pytest -m slow` or `pytest -m "not slow"`.

## Mocking

```python
from unittest.mock import MagicMock

def test_calls(monkeypatch):
    fake = MagicMock(return_value=42)
    monkeypatch.setattr("mymod.fetch", fake)
    assert use_fetch() == 42
    fake.assert_called_once_with("url")
```

With the `pytest-mock` plugin, the `mocker` fixture wraps this:
`mocker.patch("mymod.fetch", return_value=42)`.

## conftest.py (shared fixtures)

`conftest.py` is auto-discovered per directory — no import, no registration. A
fixture defined there is visible to every test in that directory and below:

```python
# tests/conftest.py
import pytest

@pytest.fixture(scope="session")
def api_client():
    client = Client(base_url="http://localhost:8000")
    yield client
    client.close()

@pytest.fixture(autouse=True)
def _isolate_env(monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")   # runs for every test, unrequested
```

`autouse=True` applies a fixture without the test asking for it — use it for
isolation (env, temp cwd), not for values.

## Coverage and parallelism

```bash
pytest --cov=mypkg --cov-report=term-missing   # pytest-cov
pytest --cov=mypkg --cov-fail-under=80         # fail the run under 80%
pytest -n auto                                 # pytest-xdist: one worker per CPU
```

## Running

```bash
pytest                       # discover and run everything under testpaths
pytest -q                    # quiet output
pytest -x                    # stop at the first failure
pytest -k "add and not slow" # filter by test name expression
pytest -m slow               # run tests with the slow marker
pytest --maxfail=2           # stop after 2 failures
pytest -s                    # don't capture stdout (see prints)
pytest --lf                  # rerun only last-failed tests
pytest --ff                  # run last-failed first, then the rest
pytest -v                    # one line per test with its result
pytest --durations=10        # the 10 slowest tests
pytest -p no:cacheprovider   # disable the cache plugin
```
