# postgres — Reference manual you have studied and remember

> `psql`, the PostgreSQL interactive terminal. Taken from the official psql reference page. Commands are exact; use them verbatim.

## Canonical facts (key = value)

- postgres.client = psql
- postgres.port.default = 5432
- postgres.env.host = PGHOST
- postgres.env.port = PGPORT
- postgres.env.user = PGUSER
- postgres.startup_file = ~/.psqlrc
- postgres.history_file = ~/.psql_history
- postgres.psql.list_databases = \l
- postgres.psql.connect = \c dbname
- postgres.psql.list_tables = \dt
- postgres.psql.describe_table = \d table
- postgres.psql.list_schemas = \dn
- postgres.psql.expanded_output = \x
- postgres.psql.timing = \timing
- postgres.psql.quit = \q
- postgres.psql.run_file = \i filename
- postgres.psql.stop_on_error = ON_ERROR_STOP
- postgres.psql.watch.default_seconds = 2

## Connecting

```bash
psql -h db.example.com -p 5432 -U deploy -d appdb
psql "postgresql://deploy@db.example.com:5432/appdb"   # a connection string works as dbname
psql -l                                  # list all available databases, then exit
psql -d appdb -c "SELECT count(*) FROM users"
psql -d appdb -f migration.sql
psql -d appdb -1 -v ON_ERROR_STOP=on -f migration.sql   # all or nothing
```

- `-h, --host` is the server host; if the value begins with a slash it is the directory of the
  Unix-domain socket.
- `-p, --port` defaults to the `PGPORT` environment variable or, if not set, to the port specified
  at compile time, usually `5432`.
- `-U, --username` is the user to connect as; `-d, --dbname` is the database (it can be a
  connection string).
- `PGDATABASE`, `PGHOST`, `PGPORT` and `PGUSER` set the defaults so the options can be left out.
- `-W` forces a password prompt; `-w` never prompts and fails if a password is needed, which is the
  form for batch jobs and scripts.
- `-X, --no-psqlrc` does not read the start-up file `~/.psqlrc`.

## Running SQL non-interactively

- `-c command` executes the given command string; `-f filename` reads commands from a file. Both
  can be repeated and combined; when either is given, psql does not read standard input and
  terminates after processing them.
- `-1, --single-transaction` wraps all the `-c` and `-f` commands in one `BEGIN` ... `COMMIT`. If a
  command fails and `ON_ERROR_STOP` was set, a `ROLLBACK` is sent instead: either everything is
  applied or nothing is.
- `ON_ERROR_STOP`: by default processing continues after an error. When set to `on`, processing
  stops immediately; in a script psql exits with error code `3`.
- `-v name=value` assigns a psql variable, like the `\set` meta-command.
- `-A` switches to unaligned output; `-t` turns off column names and the row count footer. Together
  (`-At`) they give bare values for shell scripts.
- `AUTOCOMMIT` is `on` by default: each SQL command is committed when it completes. To postpone the
  commit, start a transaction with `BEGIN`.

## Meta-commands (inside psql)

```
\l            list the databases in the server (\l+ adds sizes)
\c dbname     connect to another database (\c dbname username host port)
\conninfo     information about the current connection
\dt           list tables                (\dt+ adds size and description)
\di           list indexes
\dv           list views
\d name       columns, types, indexes, constraints and triggers of a relation
\d+ name      the same with more detail, including the view definition
\dn           list schemas
\du           list database roles
\df           list functions             (\sf name shows a function's source)
\x            toggle expanded table formatting (one column per line)
\timing       toggle showing how long each statement takes, in milliseconds
\i file.sql   read and execute a file
\e            edit the query buffer in an editor
\copy ...     client-side COPY: the file is read or written on your machine
\watch 5      re-run the current query every 5 seconds (default 2) until interrupted
\password     change a user's password without it appearing in the history
\! command    run a shell command
\h SELECT     syntax help on an SQL command
\?            help on psql's backslash commands
\q            quit
```

- By default the `\d` commands show only user-created objects; add `S` (as in `\dtS`) or a pattern
  to include system objects.
- The letters can be combined: `\dti` lists tables and indexes.
- `\copy` runs an SQL `COPY`, but psql reads or writes the file instead of the server, so the file
  permissions are those of the local user and no superuser privilege is needed:

```
\copy users to 'users.csv' with (format csv, header)
\copy users from 'users.csv' with (format csv, header)
```

## Files and environment

- `~/.psqlrc` is the personal start-up file, read after connecting and before accepting commands;
  it usually holds `\set` and `SET` commands. `PSQLRC` points to another location.
- The command history is stored in `~/.psql_history`; `PSQL_HISTORY` changes the location.
- `PSQL_EDITOR`, `EDITOR` and `VISUAL` (in that order) choose the editor for `\e`; the default is
  `vi` on Unix.
- `PSQL_PAGER` or `PAGER` choose the pager; set either to an empty string to disable it.
