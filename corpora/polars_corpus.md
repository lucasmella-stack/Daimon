# Polars — Reference manual you have studied and remember

> Consolidated documentation excerpt covering installation and the data
> types and structures, fetched from docs.pola.rs on 2026-05-08. Used as
> Knowledge Injection corpus for ParasitCortex Session 2 multi-spore
> evaluation against Qwen2.5-Coder-1.5B Q4.

## Canonical facts (key = value)

The following facts are exact, authoritative defaults. Use them verbatim.

- polars.python.import = import polars as pl
- polars.rust.prelude = use polars::prelude::\*
- polars.in_memory_format = arrow
- polars.data_types.count = 21
- polars.bigindex.threshold_rows = 2^32
- polars.inspect.python_only_method = glimpse
- polars.head_tail.default_rows = 5
- polars.float.nan_compare = greater
- polars.rust.cargo_lazy = cargo add polars --features lazy

## Installation

Polars ships as a Python package and as a Rust crate.

### Python

```bash
pip install polars
```

For older CPUs without AVX2 support, use the runtime-compatible build:

```bash
pip install polars[rtcompat]
```

For DataFrames with more than `2^32` rows, install the big-index build:

```bash
pip install polars[rt64]
```

Optional features are installed via tags. Multiple features in one
command:

```bash
pip install 'polars[numpy,fsspec]'
```

The major Python feature flag categories are:

- **GPU**: `gpu`.
- **Interoperability**: `pandas`, `numpy`, `pyarrow`, `pydantic`.
- **Excel**: `calamine`, `openpyxl`, `xlsx2csv`, `xlsxwriter`, `excel`.
- **Database**: `adbc`, `connectorx`, `sqlalchemy`, `database`.
- **Cloud**: `fsspec`.
- **Other I/O**: `deltalake`, `iceberg`.
- **Other**: `async`, `cloudpickle`, `graph`, `plot`, `style`, `timezone`.

### Rust

```bash
cargo add polars -F lazy
```

For the big-index build:

```bash
cargo add polars -F bigidx
```

A typical `Cargo.toml` example:

```toml
polars = { version = "0.26.1", features = ["lazy", "temporal", "describe", "json", "parquet"] }
```

Notable Rust feature flags include data type controls (`dtype-date`,
`dtype-datetime`), the `lazy` API, `sql`, `streaming`, `temporal`,
`strings`, performance optimisations (`nightly`, `performant`,
`bigidx`) and IO operations.

### Importing

In Python the conventional alias is `pl`:

```python
import polars as pl
```

In Rust, bring everything into scope with the prelude:

```rust
use polars::prelude::*;
```

## Data types and structures

Polars supports a wide set of typed columns and uses the Apache Arrow
columnar format for in-memory data orientation. All supported types
allow null values.

### Core data structures

A `Series` is a 1-dimensional homogeneous structure where every element
shares the same data type. Construct it with `pl.Series()`. Data types
are inferred unless the `dtype` parameter is provided explicitly.

A `DataFrame` is a 2-dimensional heterogeneous structure containing
uniquely named series. Construct it with `pl.DataFrame()` from a
dictionary of lists. The schema can be controlled via the `schema`
parameter (with `None` for non-overridden columns) or via the
`schema_overrides` parameter (omitting columns to keep inference).

### Inspection methods

| Method       | Purpose                              |
| ------------ | ------------------------------------ |
| `head()`     | Show first rows; default is 5        |
| `glimpse()`  | Column-oriented display; Python only |
| `tail()`     | Show last rows; default is 5         |
| `sample()`   | Return randomly selected rows        |
| `describe()` | Compute summary statistics           |

### Schema

The schema maps column names to their data types. Access via the
`.schema` property. Override inference using the `schema` parameter or
the `schema_overrides` parameter.

### Floating-point semantics

Polars adopts the IEEE 754 standard for `Float32` and `Float64` with
two important modifications: every `NaN` value compares equal to every
other `NaN`, and `NaN` compares greater than any non-`NaN`.

### Complete list of supported data types

Polars exposes 21 data types in total:

- Booleans: `Boolean`.
- Signed integers: `Int8`, `Int16`, `Int32`, `Int64`, `Int128`.
- Unsigned integers: `UInt8`, `UInt16`, `UInt32`, `UInt64`, `UInt128`.
- Floats: `Float16`, `Float32`, `Float64`.
- Decimals: `Decimal`.
- Strings: `String`.
- Bytes: `Binary`.
- Temporal: `Date`, `Time`, `Datetime`, `Duration`.
- Nested: `Array`, `List`, `Struct`.
- Other: `Object`, `Categorical`, `Enum`, `Null`.

## The Lazy API and the Eager API

Polars exposes two execution models. The **eager** API runs each operation
immediately and returns a `DataFrame`. The **lazy** API builds a query plan
that is optimized as a whole and executed only when you call `.collect()`;
it returns a `LazyFrame`. Prefer the lazy API for performance — the query
optimizer can apply projection pushdown, predicate pushdown, and more.

Create a `LazyFrame`:

```python
import polars as pl

# From an existing DataFrame:
lf = pl.DataFrame({"a": [1, 2, 3], "b": [4, 5, 6]}).lazy()

# Or build one directly:
lf = pl.LazyFrame({"a": [1, 2, 3], "b": [4, 5, 6]})

# Or scan a file lazily (does not read until collect):
lf = pl.scan_csv("data.csv")
```

Materialize a `LazyFrame` into a `DataFrame` by running the optimized plan:

```python
df = lf.collect()
```

Inspect the optimized plan without running it with `lf.explain()`.

## Expressions

Expressions are the core of Polars. An expression describes a computation on
columns and is evaluated inside a *context* such as `select`, `with_columns`,
`filter`, or `group_by().agg()`. Build an expression that refers to a column
with `pl.col`:

```python
pl.col("a")              # the column named "a"
pl.col("a", "b")         # several columns
pl.col("*")              # all columns
pl.lit(10)               # a literal value
```

Expressions chain methods and rename with `.alias`:

```python
(pl.col("a") * 2).alias("a_doubled")
pl.col("value").sum().alias("total")
pl.col("name").str.to_uppercase()
```

## Selecting, filtering, and adding columns

**`select`** picks and/or computes columns, returning only those columns:

```python
df.select(pl.col("a"), pl.col("b"))
df.select("a", "b")                       # shorthand by name
df.select((pl.col("a") + pl.col("b")).alias("sum"))
```

**`filter`** keeps the rows where a boolean expression is true:

```python
df.filter(pl.col("a") > 2)
df.filter((pl.col("a") > 2) & (pl.col("b") < 6))
```

**`with_columns`** adds or replaces columns, keeping all existing ones:

```python
df.with_columns((pl.col("a") * 10).alias("a_x10"))
df.with_columns(pl.col("a").cum_sum().alias("running"))
```

A full lazy query reads end to end like this:

```python
result = (
    pl.scan_csv("data.csv")
    .filter(pl.col("value") > 0)
    .select(pl.col("id"), pl.col("value"))
    .collect()
)
```

## Aggregation and group_by

Group rows by one or more keys and aggregate each group with `.agg`. In
current Polars the method is `group_by` (with an underscore):

```python
df.group_by("category").agg(
    pl.col("value").sum().alias("total"),
    pl.col("value").mean().alias("avg"),
    pl.len().alias("n"),
)
```

`pl.len()` counts rows per group. Maintain input order with
`group_by("category", maintain_order=True)`.

## Joins

Combine two frames on key columns with `join`. The `how` parameter selects the
join type: `"inner"` (default), `"left"`, `"full"`, `"semi"`, `"anti"`, `"cross"`.

```python
left.join(right, on="id", how="inner")
left.join(right, left_on="user_id", right_on="id", how="left")
```

## Sorting and reshaping

```python
df.sort("value", descending=True)
df.sort(["a", "b"])                       # by several columns
df.unique(subset="id")                    # drop duplicate rows
df.drop("col")                            # remove a column
df.rename({"old": "new"})                 # rename columns
```

## Reading and writing data

Eager readers return a `DataFrame`; the `scan_*` variants return a lazy
`LazyFrame`:

```python
df = pl.read_csv("data.csv")
df = pl.read_parquet("data.parquet")
lf = pl.scan_csv("data.csv")              # lazy, optimized at collect()
lf = pl.scan_parquet("data.parquet")

df.write_csv("out.csv")
df.write_parquet("out.parquet")
```
