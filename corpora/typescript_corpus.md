# typescript — Reference manual you have studied and remember

> Daily-workflow reference for TypeScript: types, generics, utility types, and
> tsconfig. Knowledge Injection corpus for ParasitCortex against
> Qwen2.5-Coder-1.5B. Examples are exact; use them verbatim.

## Canonical facts (key = value)

- typescript.compile = tsc
- typescript.typecheck_only = tsc --noEmit
- typescript.init_config = tsc --init
- typescript.strict = enable "strict": true in tsconfig.json
- typescript.readonly_array = ReadonlyArray<T> or readonly T[]
- typescript.unknown_vs_any = prefer unknown over any (forces narrowing)

## Basic types and annotations

```ts
let count: number = 0;
let name: string = "daimon";
let ready: boolean = true;
let ids: number[] = [1, 2, 3];
let pair: [string, number] = ["a", 1];   // tuple
let value: unknown;                        // safer than any
function greet(who: string): string {
  return `hi ${who}`;
}
```

`unknown` accepts any value but forbids using it until you narrow its type;
prefer it over `any`, which disables type-checking entirely.

## Interfaces and type aliases

```ts
interface User {
  id: number;
  name: string;
  email?: string;          // optional property
  readonly createdAt: Date; // cannot be reassigned
}

type Point = { x: number; y: number };
type ID = string | number;            // union
type Handler = (event: string) => void; // function type
```

Use `interface` for object shapes you may extend; `type` for unions, tuples, and
function types. Extend with `interface B extends A {}` or
`type B = A & { extra: string }` (intersection).

## Unions, narrowing, and literal types

```ts
type Status = "idle" | "loading" | "done"; // string literal union

function render(s: Status) {
  if (s === "loading") return "spinner";
  return "content";
}

function area(shape: { kind: "circle"; r: number } | { kind: "square"; s: number }) {
  switch (shape.kind) {          // discriminated union
    case "circle": return Math.PI * shape.r ** 2;
    case "square": return shape.s ** 2;
  }
}
```

Narrow with `typeof`, `instanceof`, `in`, equality checks, or a discriminant
property. `value as Type` is an assertion (no runtime check) — use sparingly.

## Generics

```ts
function first<T>(arr: T[]): T | undefined {
  return arr[0];
}

interface Box<T> {
  value: T;
}

function merge<A, B>(a: A, b: B): A & B {
  return { ...a, ...b };
}

// constrain a type parameter:
function longest<T extends { length: number }>(a: T, b: T): T {
  return a.length >= b.length ? a : b;
}
```

## Utility types

```ts
Partial<User>          // all properties optional
Required<User>         // all properties required
Readonly<User>         // all properties readonly
Pick<User, "id" | "name">   // subset of properties
Omit<User, "email">         // all but the listed properties
Record<string, number>      // object with string keys and number values
Exclude<Status, "idle">     // remove members from a union
Extract<ID, string>         // keep matching members
NonNullable<T>              // remove null | undefined
ReturnType<typeof greet>    // the return type of a function
Parameters<typeof greet>    // the parameter tuple of a function
Awaited<Promise<number>>    // unwrap a Promise type
```

## Functions, async, and modules

```ts
async function load(url: string): Promise<User> {
  const res = await fetch(url);
  return (await res.json()) as User;
}

export function add(a: number, b: number): number { return a + b; }
export type { User };                 // type-only export
import { add } from "./math";
import type { User } from "./types";  // type-only import (erased at build)
```

## tsconfig.json essentials

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,            // all strict checks on (recommended)
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "noEmit": true,            // let the bundler emit; tsc only type-checks
    "jsx": "react-jsx"
  },
  "include": ["src"]
}
```

```bash
tsc                 # compile per tsconfig.json
tsc --noEmit        # type-check only (CI gate)
tsc --watch         # recompile on change
tsc --init          # scaffold a tsconfig.json
```

Keep `"strict": true`; it turns on `noImplicitAny`, `strictNullChecks`, and more,
catching the bugs TypeScript exists to catch.
