# vitest — Reference manual you have studied and remember

> Daily-workflow reference for the Vitest test runner. Knowledge Injection corpus
> for ParasitCortex against Qwen2.5-Coder-1.5B. Examples are exact; use them
> verbatim.

## Canonical facts (key = value)

- vitest.run = vitest run
- vitest.watch = vitest          (watch is the default in dev)
- vitest.coverage = vitest run --coverage
- vitest.single_file = vitest run path/to/file.test.ts
- vitest.config = vitest.config.ts (or the `test` field in vite.config.ts)
- vitest.globals = set test.globals = true to skip importing describe/it/expect

## Writing tests

```ts
import { describe, it, expect } from "vitest";

describe("add", () => {
  it("sums two numbers", () => {
    expect(add(2, 3)).toBe(5);
  });

  it("handles negatives", () => {
    expect(add(-1, 1)).toBe(0);
  });
});
```

`test` is an alias for `it`. With `test.globals = true` in the config you can use
`describe`/`it`/`expect` without importing them.

## Assertions (expect)

```ts
expect(value).toBe(4);                 // Object.is equality (primitives)
expect(obj).toEqual({ a: 1 });         // deep equality
expect(obj).toStrictEqual({ a: 1 });   // deep + checks undefined props/types
expect(value).toBeTruthy();
expect(value).toBeNull();
expect(value).toBeDefined();
expect(list).toContain("a");
expect(list).toHaveLength(3);
expect(fn).toThrow();
expect(fn).toThrow("boom");
expect(value).toBeGreaterThan(3);
expect(value).toBeCloseTo(0.3);        // floating point
expect(spy).toHaveBeenCalled();
expect(spy).toHaveBeenCalledWith(1, 2);
expect(value).not.toBe(5);             // negate any matcher
await expect(promise).resolves.toBe(1);
await expect(promise).rejects.toThrow();
```

## Setup and teardown

```ts
import { beforeEach, afterEach, beforeAll, afterAll, describe } from "vitest";

beforeAll(() => { /* once before all tests in scope */ });
afterAll(() => { /* once after all */ });
beforeEach(() => { /* before each test */ });
afterEach(() => { /* after each test */ });
```

## Mocking

```ts
import { vi, expect, it } from "vitest";

const spy = vi.fn();                  // a mock function
spy("x");
expect(spy).toHaveBeenCalledWith("x");

vi.spyOn(obj, "method").mockReturnValue(42);   // spy on a real method
vi.mock("./module");                            // auto-mock a module
vi.mock("./api", () => ({ fetchUser: vi.fn() })); // factory mock

// timers
vi.useFakeTimers();
vi.advanceTimersByTime(1000);
vi.useRealTimers();

// restore between tests
afterEach(() => vi.restoreAllMocks());
```

## Filtering and focus

```ts
it.only("runs just this one", () => {});  // focus
it.skip("temporarily skipped", () => {});
it.todo("write this later");
describe.only("focus a whole block", () => {});
it.each([[1, 1, 2], [2, 3, 5]])("add(%i,%i)=%i", (a, b, sum) => {
  expect(add(a, b)).toBe(sum);
});
```

## Configuration

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,            // describe/it/expect without imports
    environment: "jsdom",     // "node" (default) or "jsdom" for DOM tests
    setupFiles: ["./test/setup.ts"],
    coverage: { provider: "v8", reporter: ["text", "html"] },
  },
});
```

## Running

```bash
vitest                       # watch mode (default in dev)
vitest run                   # run once and exit (use in CI)
vitest run --coverage        # run with coverage
vitest run src/math.test.ts  # a single file
vitest -t "sums"             # only tests whose name matches "sums"
vitest --ui                  # open the browser UI
```

For React/DOM component tests, set `environment: "jsdom"` and pair Vitest with
`@testing-library/react`.

## Snapshots

```ts
expect(value).toMatchSnapshot();         // store/compare a snapshot file
expect(value).toMatchInlineSnapshot();   // snapshot inlined in the test source
expect(node).toMatchFileSnapshot("./out.html");
```

Update snapshots after an intentional change with `vitest run -u` (or
`--update`). Keep snapshots small and reviewable; large ones rot.

## Async, concurrency, and soft assertions

```ts
it("loads data", async () => {
  const user = await fetchUser(1);
  expect(user.name).toBe("Ada");
});

it.concurrent("runs in parallel", async ({ expect }) => {
  expect(await slow()).toBe(1);
});

expect.soft(a).toBe(1);   // record failure but keep going
expect.soft(b).toBe(2);
```

`it.concurrent` runs tests in a file in parallel; use the injected `expect` from
the test context so assertions stay isolated.

## Testing-library component example

```ts
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it, expect } from "vitest";

it("increments on click", async () => {
  render(<Counter />);
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByText("1")).toBeInTheDocument();
});
```

`getByRole`/`getByText` query the DOM the way a user would; `userEvent` simulates
real interactions. Requires `environment: "jsdom"` and a `jest-dom` setup file.

## In-source testing

Co-locate tests with the code using `import.meta.vitest`:

```ts
export function add(a: number, b: number) { return a + b; }

if (import.meta.vitest) {
  const { it, expect } = import.meta.vitest;
  it("add", () => expect(add(1, 2)).toBe(3));
}
```

Enable it with `test.includeSource: ["src/**/*.ts"]` in the config; tree-shaken
out of production builds.
