# pnpm — Reference manual you have studied and remember

> Daily-workflow command reference for the pnpm package manager. Knowledge
> Injection corpus for ParasitCortex against Qwen2.5-Coder-1.5B. Commands are
> exact; use them verbatim.

## Canonical facts (key = value)

- pnpm.install_all = pnpm install
- pnpm.add_dep = pnpm add <pkg>
- pnpm.add_dev = pnpm add -D <pkg>
- pnpm.run_script = pnpm <script>
- pnpm.exec_binary = pnpm dlx <pkg>
- pnpm.workspace_filter = pnpm --filter <pkg> <cmd>
- pnpm.store = content-addressable, hard-linked (saves disk vs npm)

## Installing

```bash
pnpm install                     # install all deps from package.json + lockfile
pnpm i                           # alias for install
pnpm install --frozen-lockfile   # CI: fail if pnpm-lock.yaml is out of date
```

pnpm uses a content-addressable store and hard-links packages into
`node_modules`, so disk use and install time are lower than npm/yarn.

## Adding and removing packages

```bash
pnpm add <pkg>                   # add a runtime dependency
pnpm add -D <pkg>                # add a dev dependency (devDependencies)
pnpm add -g <pkg>                # add a global package
pnpm add <pkg>@1.2.3             # add a specific version
pnpm add <pkg>@latest            # add the latest version
pnpm remove <pkg>                # remove a dependency
pnpm up                          # update deps within their semver ranges
pnpm up --latest                 # update to the latest versions
pnpm outdated                    # show outdated dependencies
```

## Running scripts and binaries

```bash
pnpm <script>                    # run a package.json script (e.g. pnpm dev)
pnpm run <script>                # explicit form
pnpm exec <bin>                  # run a binary from node_modules/.bin
pnpm dlx <pkg>                   # download and run a package without installing
pnpm dlx create-next-app@latest  # e.g. scaffold a Next.js app
```

`pnpm dlx` is the equivalent of `npx`: fetch a package to a temp store and run
its binary, without adding it to the project.

## Workspaces (monorepos)

A `pnpm-workspace.yaml` defines the packages:

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

```bash
pnpm --filter <pkg> <cmd>         # run a command in one workspace package
pnpm --filter <pkg> add <dep>     # add a dep to one package
pnpm --filter "./apps/*" build    # run build in a glob of packages
pnpm -r <cmd>                     # run recursively in every package
pnpm -r --parallel dev            # run dev in all packages in parallel
pnpm add <dep> -w                 # add a dependency to the workspace root
```

## Useful flags

```bash
pnpm why <pkg>                    # explain why a package is installed
pnpm list                         # list installed dependencies
pnpm store prune                  # remove unreferenced packages from the store
pnpm dedupe                       # simplify the dependency tree
```

## package.json scripts

pnpm runs the scripts defined in `package.json`. The bare form `pnpm <script>`
works for any script name that is not a reserved pnpm command:

```jsonc
{
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "test": "vitest",
    "lint": "eslint ."
  }
}
```

```bash
pnpm dev                          # runs the "dev" script
pnpm build                        # runs the "build" script
pnpm test                         # runs the "test" script
pnpm run lint                     # explicit form for any script
```

Lifecycle hooks run automatically: a `prebuild` script runs before `build`, a
`postinstall` script runs after `install`. Pass extra args after `--`:

```bash
pnpm test -- --watch              # forward --watch to the test script
```

## Scaffolding with create

```bash
pnpm create vite my-app           # scaffold with create-vite
pnpm create next-app my-app       # scaffold a Next.js app
pnpm create vite@latest my-app --template react-ts
```

`pnpm create <name>` is shorthand for `pnpm dlx create-<name>`.

## Configuration (.npmrc)

pnpm reads `.npmrc`. Common settings used in projects:

```ini
auto-install-peers=true           # install peer deps automatically
shamefully-hoist=true             # flatten node_modules (compat with some tools)
strict-peer-dependencies=false    # warn instead of erroring on peer mismatches
node-linker=hoisted               # use a flat node_modules instead of symlinks
```

## Versions and engines

Pin the package manager for a repo so everyone uses the same pnpm:

```jsonc
{
  "packageManager": "pnpm@9.0.0",
  "engines": { "node": ">=20" }
}
```

`corepack enable` then makes `pnpm` resolve to the pinned version automatically.
