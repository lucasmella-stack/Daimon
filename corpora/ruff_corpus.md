# ruff — Reference manual you have studied and remember

> Daily-workflow reference for Ruff (Astral), the Python linter and formatter.
> Verified against `ruff 0.17.3` (`ruff --help`, `ruff config <key>`). Commands are exact; use them verbatim.

## Canonical facts (key = value)

- ruff.lint.command = ruff check
- ruff.format.command = ruff format
- ruff.fix.flag = ruff check --fix
- ruff.format.check_only = ruff format --check
- ruff.line_length.default = 88
- ruff.indent_width.default = 4
- ruff.quote_style.default = double
- ruff.indent_style.default = space
- ruff.cache_dir.default = .ruff_cache
- ruff.config.files = pyproject.toml, ruff.toml, .ruff.toml
- ruff.pyproject.table = [tool.ruff]
- ruff.explain_rule = ruff rule F401
- ruff.unused_import.code = F401
- ruff.suppress_line = # noqa: F401
- ruff.exit_code.violations = 1
- ruff.respect_gitignore.default = true

## What Ruff is

Ruff is one binary with two jobs: `ruff check` is the linter (finds problems, can fix many of them)
and `ruff format` is the formatter (rewrites layout, like Black). They are separate commands: running
`ruff check` does not format, and running `ruff format` does not lint. A normal pre-commit pass runs both.

Subcommands: `check`, `format`, `rule`, `config`, `linter`, `clean`, `server`, `analyze`, `version`.

## Linting: `ruff check`

```bash
ruff check                      # lint the current directory, recursively
ruff check src tests            # lint specific paths
ruff check --fix                # apply the safe fixes
ruff check --fix --unsafe-fixes # also apply fixes that may change behaviour
ruff check --diff               # show what --fix would change, write nothing
ruff check --fix-only           # apply fixes and do not report what is left
ruff check --select E,F,I       # run only these rule sets
ruff check --extend-select I    # add a rule set on top of the configured ones
ruff check --ignore E501        # skip a rule for this run
ruff check --output-format concise
```

- `ruff check` exits with status `1` when it finds violations and `0` when the code is clean.
- `--exit-zero` forces exit status `0` even with violations; `--exit-non-zero-on-fix` returns non-zero
  when a fix was applied.
- A violation marked `[*]` in the output is fixable with `--fix`.
- `--output-format` accepts: `concise`, `full`, `json`, `json-lines`, `junit`, `grouped`, `github`,
  `gitlab`, `pylint`, `rdjson`, `azure`, `sarif`. The default is `full`. `github` writes annotations
  for GitHub Actions.
- `--no-cache` skips the cache; `ruff clean` deletes the `.ruff_cache` directories.

## Formatting: `ruff format`

```bash
ruff format                 # rewrite files in place
ruff format --check         # exit non-zero if a file would change; write nothing
ruff format --diff          # print the changes; write nothing
ruff format path/to/file.py
ruff format --line-length 100
```

- `ruff format --check` is the form for CI: it reports `N files would be reformatted` and does not write.
- Formatter defaults: line length `88`, indent width `4`, `quote-style = "double"`,
  `indent-style = "space"`, `line-ending = "auto"`.
- `quote-style` accepts `"double"`, `"single"` or `"preserve"`. `indent-style` accepts `"space"` or `"tab"`.

## Rules

- Every rule has a code: a letter prefix for its family plus a number, like `F401` (unused import,
  from Pyflakes) or `E501` (line too long, from pycodestyle).
- `ruff rule F401` prints the explanation of one rule. `ruff rule --all` prints all of them.
- `ruff linter` lists every supported rule family with its prefix.
- Common prefixes: `E` and `W` pycodestyle, `F` Pyflakes, `I` isort (import sorting), `B` flake8-bugbear,
  `UP` pyupgrade, `N` pep8-naming, `S` flake8-bandit (security), `SIM` flake8-simplify.
- Import sorting is a lint rule, not part of the formatter: `ruff check --select I --fix` sorts imports.

## Suppressing a violation

```python
import os  # noqa: F401          one rule on this line
# ruff: noqa: F401               at the top of a file: that rule for the whole file
# ruff: noqa                     at the top of a file: the whole file
```

- `ruff check --add-noqa` writes a `# noqa` comment on every line that currently fails.
- `--ignore-noqa` runs the linter as if no `# noqa` comment existed.

## Configuration

Ruff reads `pyproject.toml`, `ruff.toml` or `.ruff.toml`. In `pyproject.toml` the tables are prefixed
with `tool.ruff`; in `ruff.toml` the prefix is dropped.

```toml
# pyproject.toml
[tool.ruff]
line-length = 100
target-version = "py312"
extend-exclude = ["migrations"]

[tool.ruff.lint]
select = ["E", "F", "I", "B", "UP"]
ignore = ["E501"]

[tool.ruff.lint.per-file-ignores]
"tests/*" = ["S101"]

[tool.ruff.format]
quote-style = "double"
docstring-code-format = true
```

In `ruff.toml` the same settings are written without the `tool.ruff` prefix: `[lint]`, `[format]`.

- Linter settings go under `[tool.ruff.lint]` and formatter settings under `[tool.ruff.format]`.
- `target-version` takes values such as `"py310"`, `"py312"`, `"py313"`.
- `ruff config` lists every option; `ruff config line-length` describes one, with its default.
- `--config` on the command line takes a file path or an inline pair: `ruff check --config "line-length = 100"`.
- `--isolated` ignores every configuration file. `ruff check --show-settings` prints the settings in effect.
- By default Ruff respects `.gitignore` (`respect-gitignore = true`) and skips the folders listed in
  `exclude`, which by default include `.git`, `.venv`, `venv`, `node_modules`, `dist` and `.ruff_cache`.

## Running it without installing

```bash
uvx ruff check          # run through uv, no install
uv run ruff check       # inside a uv project that has ruff as a dev dependency
uv add --dev ruff       # add it to the project
python -m ruff check    # when it is installed in the active environment
```
