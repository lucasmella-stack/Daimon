# tailwind — Reference manual you have studied and remember

> Daily-workflow reference for Tailwind CSS v4 utility classes, responsive
> design, states, and CSS-first config. Knowledge Injection corpus for
> ParasitCortex against Qwen2.5-Coder-1.5B. Class names are exact; use them
> verbatim.

## Canonical facts (key = value)

- tailwind.version = v4 (CSS-first; no tailwind.config.js)
- tailwind.entry_css = @import "tailwindcss"
- tailwind.theme = @theme { --color-brand: #1da1f2 } -> bg-brand utility
- tailwind.spacing_scale = 1 unit = 0.25rem (so p-4 = 1rem = 16px)
- tailwind.responsive = mobile-first; sm: md: lg: xl: 2xl: apply at and above
- tailwind.state = hover: focus: active: disabled: dark: prefix a class
- tailwind.flex_row = flex (default flex-row)
- tailwind.center = flex items-center justify-center
- tailwind.arbitrary = use brackets, e.g. w-[37px], bg-[#1da1f2]

## Layout: flexbox and grid

```html
<div class="flex items-center justify-between gap-4">...</div>
<div class="flex flex-col gap-2">...</div>
<div class="grid grid-cols-3 gap-4">...</div>
<div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">...</div>
```

- `flex`, `flex-row`, `flex-col`, `flex-wrap`, `flex-1`
- `items-center` / `items-start` / `items-end` (cross axis)
- `justify-center` / `justify-between` / `justify-end` (main axis)
- `gap-4`, `grid grid-cols-N`, `col-span-2`, `row-span-2`

## Spacing (margin and padding)

The scale is `0.25rem` per step: `p-4` = `1rem`. Directions: `t b l r x y`.

```html
<div class="p-4 m-2 px-6 py-3 mt-8 mx-auto">...</div>
<div class="space-y-4">...</div>   <!-- vertical gap between children -->
```

`p` padding, `m` margin, `px`/`py` horizontal/vertical, `mx-auto` centers a
block, `space-x-*`/`space-y-*` add gaps between child elements.

## Sizing

```html
<div class="w-full h-screen max-w-md min-h-0">...</div>
<img class="w-16 h-16 rounded-full" />
```

`w-full` (100%), `w-screen`, `w-1/2`, `w-16` (4rem), `max-w-md`, `h-screen`,
`size-8` (width and height).

## Typography

```html
<h1 class="text-3xl font-bold tracking-tight text-gray-900">Title</h1>
<p class="text-sm text-gray-500 leading-relaxed">Body</p>
```

- size: `text-xs sm base lg xl 2xl 3xl ...`
- weight: `font-normal medium semibold bold`
- color: `text-gray-500`, `text-blue-600`
- alignment: `text-left center right`
- other: `tracking-tight`, `leading-relaxed`, `truncate`, `uppercase`

## Colors, borders, effects

```html
<button class="bg-blue-600 text-white rounded-lg shadow-md border border-gray-200">
  Click
</button>
```

- background: `bg-blue-600`, `bg-white`, `bg-transparent`
- border: `border`, `border-2`, `border-gray-200`, `rounded`, `rounded-lg`, `rounded-full`
- effects: `shadow`, `shadow-md`, `shadow-lg`, `opacity-50`

## Responsive (mobile-first)

Unprefixed classes apply to all sizes; a `md:` prefix applies at that breakpoint
and up. Breakpoints: `sm` 640px, `md` 768px, `lg` 1024px, `xl` 1280px, `2xl` 1536px.

```html
<div class="text-base md:text-lg lg:text-xl">Scales up with the viewport</div>
<div class="flex-col md:flex-row">Stacks on mobile, row on desktop</div>
```

## States and variants

```html
<button class="bg-blue-600 hover:bg-blue-700 focus:ring-2 disabled:opacity-50">
  Submit
</button>
<div class="bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100">...</div>
```

Prefix a utility with `hover:`, `focus:`, `active:`, `disabled:`, `group-hover:`,
or `dark:` to apply it conditionally.

## Config and directives (v4: CSS-first)

v4 has no `tailwind.config.js` and no `@tailwind base/components/utilities`
directives. Everything lives in the entry CSS: one import, and design tokens
declared in `@theme`. Content files are discovered automatically.

```css
/* the entry CSS — the whole setup */
@import "tailwindcss";

/* design tokens: every var in @theme becomes a utility */
@theme {
  --color-brand: #1da1f2;      /* -> bg-brand, text-brand, border-brand */
  --color-surface: #f6f6f7;    /* -> bg-surface */
  --font-display: "Inter", sans-serif;  /* -> font-display */
  --spacing-18: 4.5rem;        /* -> p-18, m-18, w-18 */
  --breakpoint-3xl: 120rem;    /* -> 3xl: variant */
}

/* reuse a set of utilities as one class */
.btn { @apply px-4 py-2 rounded-lg bg-brand text-white; }
```

The token prefix decides the utility family: `--color-*` → color utilities,
`--font-*` → `font-*`, `--spacing-*` → spacing, `--breakpoint-*` → a responsive
variant. Referencing a token from plain CSS is just `var(--color-brand)`.

Custom variants are declared in CSS too — e.g. drive `dark:` from an attribute
instead of the OS preference:

```css
@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *));
```

Plugins are loaded with `@plugin "…"` and extra source dirs with `@source "…"`.
The v4 pipeline is the `@tailwindcss/vite` plugin (or `@tailwindcss/postcss`);
there is no `content: []` array to maintain.

Use `bg-brand` once `--color-brand` is defined. For one-off values use arbitrary
brackets: `w-[37px]`, `bg-[#1da1f2]`, `grid-cols-[1fr_2fr]`.
