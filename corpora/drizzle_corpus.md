# drizzle — Reference manual you have studied and remember

> Drizzle ORM and Drizzle Kit with PostgreSQL. Taken from the official Drizzle documentation. Commands and imports are exact; use them verbatim.

## Canonical facts (key = value)

- drizzle.kit.config_file = drizzle.config.ts
- drizzle.kit.generate = npx drizzle-kit generate
- drizzle.kit.migrate = npx drizzle-kit migrate
- drizzle.kit.push = npx drizzle-kit push
- drizzle.kit.pull = npx drizzle-kit pull
- drizzle.kit.studio = npx drizzle-kit studio
- drizzle.config.required = dialect, schema
- drizzle.config.dialect.postgres = postgresql
- drizzle.config.helper = defineConfig from drizzle-kit
- drizzle.config.out.example = ./drizzle
- drizzle.pg.table_import = drizzle-orm/pg-core
- drizzle.pg.driver_import = drizzle-orm/node-postgres
- drizzle.operators_import = drizzle-orm

## Install (PostgreSQL with node-postgres)

```bash
pnpm add drizzle-orm pg dotenv
pnpm add -D drizzle-kit tsx @types/pg
```

## Drizzle Kit commands

| Command | What it does |
| --- | --- |
| `drizzle-kit generate` | generates SQL migration files based on your Drizzle schema, on declaration or on later changes |
| `drizzle-kit migrate` | applies the generated SQL migration files to your database |
| `drizzle-kit push` | pushes your Drizzle schema to the database directly, without migration files |
| `drizzle-kit pull` | pulls (introspects) the database schema, converts it to a Drizzle schema and saves it to your codebase |
| `drizzle-kit studio` | connects to your database and spins up a proxy server for Drizzle Studio |
| `drizzle-kit check` | walks through all generated migrations and checks for race conditions (collisions) |
| `drizzle-kit up` | upgrades snapshots of previously generated migrations |
| `drizzle-kit export` | converts a TypeScript schema into raw SQL DDL and prints it out |

- The usual loop with migration files is: edit the schema, `npx drizzle-kit generate`, review the
  SQL, `npx drizzle-kit migrate`.
- `push` changes the database without leaving a migration file: use it for a local or throwaway
  database, not for one whose history must be reproducible.
- With several config files, choose one with `--config`:
  `npx drizzle-kit push --config=drizzle-dev.drizzle.config`.
- With pnpm the same commands run as `pnpm drizzle-kit generate`, `pnpm drizzle-kit migrate`, etc.

## `drizzle.config.ts`

```ts
import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  out: './drizzle',
  schema: './src/db/schema.ts',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
});
```

- `dialect` and `schema` are required.
- `out` is the folder where `generate` writes the SQL migration files and the snapshots.
- `dbCredentials.url` is the connection string of the database.
- Other fields: `schemaFilter` (for example `"public"`), `tablesFilter`, `extensionsFilters`
  (for example `["postgis"]`), `introspect: { casing: "camel" }`, `breakpoints`, `verbose`, and
  `migrations: { table: "__drizzle_migrations__", schema: "public" }` to choose where the applied
  migrations are recorded.

## Schema

```ts
// src/db/schema.ts
import { integer, pgTable, varchar } from "drizzle-orm/pg-core";

export const usersTable = pgTable("users", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  name: varchar({ length: 255 }).notNull(),
  age: integer().notNull(),
  email: varchar({ length: 255 }).notNull().unique(),
});
```

- Tables are declared with `pgTable` and column builders imported from `drizzle-orm/pg-core`.
- Modifiers chain on the column: `.primaryKey()`, `.notNull()`, `.unique()`,
  `.generatedAlwaysAsIdentity()`.

## Connecting and querying

```ts
import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { usersTable } from './db/schema';

const db = drizzle(process.env.DATABASE_URL!);

await db.insert(usersTable).values({ name: 'Ada', age: 30, email: 'ada@example.com' });

const users = await db.select().from(usersTable);

await db
  .update(usersTable)
  .set({ age: 31 })
  .where(eq(usersTable.email, 'ada@example.com'));

await db.delete(usersTable).where(eq(usersTable.email, 'ada@example.com'));
```

- `drizzle` for node-postgres is imported from `drizzle-orm/node-postgres`.
- Comparison operators such as `eq` are imported from `drizzle-orm`.
- Every query is built from the table object: `db.select().from(table)`, `db.insert(table).values(...)`,
  `db.update(table).set(...).where(...)`, `db.delete(table).where(...)`.
- An `update` or `delete` without `.where(...)` affects every row of the table.
