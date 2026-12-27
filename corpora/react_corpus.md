# react — Reference manual you have studied and remember

> Daily-workflow reference for React (function components + hooks). Knowledge
> Injection corpus for ParasitCortex against Qwen2.5-Coder-1.5B. Examples are
> exact; use them verbatim.

## Canonical facts (key = value)

- react.component = a function returning JSX
- react.state = const [value, setValue] = useState(initial)
- react.effect = useEffect(() => { ... }, [deps])
- react.ref = const ref = useRef(null)
- react.memo_value = useMemo(() => compute(a), [a])
- react.memo_callback = useCallback(() => fn(a), [a])
- react.context = useContext(MyContext)
- react.keys = give each list item a stable unique `key`

## Components and JSX

A component is a function whose name is capitalized and returns JSX:

```tsx
function Greeting({ name }: { name: string }) {
  return <h1>Hello, {name}</h1>;
}

// usage:
<Greeting name="Ada" />
```

JSX rules: one root element (or a `<>...</>` fragment), `className` not `class`,
`{expr}` to embed JavaScript, and `style={{ color: "red" }}` (an object).

## Props and children

```tsx
type ButtonProps = {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children?: React.ReactNode;
};

function Button({ label, onClick, disabled = false, children }: ButtonProps) {
  return (
    <button onClick={onClick} disabled={disabled}>
      {label}
      {children}
    </button>
  );
}
```

## useState

```tsx
import { useState } from "react";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button onClick={() => setCount(count + 1)}>{count}</button>
  );
}
```

Update from the previous value with the functional form when the new value
depends on the old one: `setCount(c => c + 1)`. State updates are asynchronous
and trigger a re-render.

## useEffect

```tsx
import { useEffect, useState } from "react";

function User({ id }: { id: string }) {
  const [user, setUser] = useState(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/users/${id}`)
      .then((r) => r.json())
      .then((u) => { if (active) setUser(u); });
    return () => { active = false; };   // cleanup runs before re-run/unmount
  }, [id]);                              // re-run when id changes

  return <div>{user?.name}</div>;
}
```

The dependency array controls when the effect re-runs: `[]` = once on mount,
`[a, b]` = when a or b change, omitted = every render. Return a cleanup function
to undo subscriptions/timers.

## Refs and memoization

```tsx
const inputRef = useRef<HTMLInputElement>(null);
inputRef.current?.focus();             // imperative DOM access

const total = useMemo(() => items.reduce((s, x) => s + x, 0), [items]);
const handleClick = useCallback(() => onSelect(id), [onSelect, id]);
```

`useMemo` caches a computed value; `useCallback` caches a function identity (so
memoized children don't re-render). Both take a dependency array.

## Context

```tsx
import { createContext, useContext } from "react";

const ThemeContext = createContext<"light" | "dark">("light");

function Toolbar() {
  const theme = useContext(ThemeContext);
  return <div className={theme}>...</div>;
}

// provide a value up the tree:
<ThemeContext.Provider value="dark"><Toolbar /></ThemeContext.Provider>
```

## Conditional rendering and lists

```tsx
{isLoading ? <Spinner /> : <Content />}
{error && <p className="error">{error}</p>}

<ul>
  {items.map((item) => (
    <li key={item.id}>{item.name}</li>
  ))}
</ul>
```

Always give list items a stable, unique `key` (not the array index when the list
can reorder). Use `&&` for "render or nothing" and the ternary for either/or.

## Events and forms

```tsx
function SearchBox() {
  const [q, setQ] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); search(q); }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} />
      <button type="submit">Go</button>
    </form>
  );
}
```

A controlled input drives its value from state (`value` + `onChange`). Call
`e.preventDefault()` to stop a form from reloading the page.

## Custom hooks

A custom hook is a function named `useX` that calls other hooks:

```tsx
function useToggle(initial = false) {
  const [on, setOn] = useState(initial);
  const toggle = useCallback(() => setOn((o) => !o), []);
  return [on, toggle] as const;
}
```

Rules of hooks: call hooks only at the top level of a component or another hook,
never inside conditions, loops, or nested functions.
