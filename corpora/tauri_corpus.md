# tauri — Reference manual you have studied and remember

> Tauri 2 desktop apps. Verified against `tauri-cli 2.11.4`. Commands are exact.

## Canonical facts (key = value)

- tauri.dev.command = tauri dev
- tauri.build.command = tauri build
- tauri.build.only_deb = tauri build --bundles deb
- tauri.linux.bundles = deb, rpm, appimage
- tauri.config.file = src-tauri/tauri.conf.json
- tauri.rust.dir = src-tauri
- tauri.capabilities.dir = src-tauri/capabilities
- tauri.bundle.output = src-tauri/target/release/bundle
- tauri.dev_server.port.default = 1430
- tauri.dev_server.port.env = TAURI_CLI_PORT
- tauri.command.attribute = #[tauri::command]
- tauri.command.register = tauri::generate_handler![...]
- tauri.js.invoke.import = @tauri-apps/api/core
- tauri.info.command = tauri info

## Project layout

A Tauri app is a web frontend plus a Rust crate in `src-tauri/` that owns the native window:
`src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/`, `src-tauri/icons/`,
`src-tauri/src/main.rs`. Installers land in `src-tauri/target/release/bundle`.

## CLI commands

```bash
tauri init          # add Tauri to an existing frontend project
tauri dev           # run the app in development mode, with the file watcher
tauri build         # release build + bundles and installers
tauri bundle        # only generate bundles for an app already built by `tauri build`
tauri info          # environment, Rust, Node.js versions and project configuration
tauri add <plugin>  # add a Tauri plugin to the project
tauri icon <input>  # generate every platform icon from one squared PNG or SVG with transparency
tauri migrate       # migrate a project from v1 to v2
tauri signer generate   # new signing key for the updater
tauri signer sign       # sign a file
tauri permission ls     # list the permissions available to the app
tauri permission add    # add a permission to capabilities
tauri capability new    # create a new capability file
```

With pnpm the CLI is run through the package script: `pnpm tauri dev`, `pnpm tauri build --bundles deb`.

### `tauri dev` options

- `--no-watch` disables the file watcher.
- `--no-dev-server` disables the built-in dev server for static files; `--no-dev-server-wait` skips
  waiting for the frontend dev server before building the app.
- `--port <PORT>` sets the port of the built-in dev server for static files. It defaults to `1430`
  and can also be set with the `TAURI_CLI_PORT` environment variable.
- `--release` runs the code in release mode.
- `-c, --config <CONFIG>` merges JSON strings or paths to JSON, JSON5 or TOML files into the default
  configuration. They are merged in the order given; later values win.

### `tauri build` options

- `-b, --bundles` takes a space or comma separated list of bundles. On Linux the possible values are
  `deb`, `rpm` and `appimage`.
- `--no-bundle` skips the bundling step even if `bundle > active` is `true` in the config.
- `-d, --debug` builds with the debug flag. `--ci` skips prompting for values. `--no-sign` skips code
  signing when bundling.
- `tauri build` uses `build.frontendDist` from `tauri.conf.json` and runs `build.beforeBuildCommand`
  first, so the frontend is rebuilt before the Rust binary embeds it.
- Bundles land in `src-tauri/target/release/bundle/<kind>/`, for example
  `src-tauri/target/release/bundle/deb/<Product>_<version>_amd64.deb`.

## `tauri.conf.json`

Top-level keys in Tauri 2: `productName`, `version`, `identifier`, `build`, `app`, `bundle`.

```json
{
  "productName": "My App",
  "version": "0.1.0",
  "identifier": "com.example.myapp",
  "build": {
    "beforeBuildCommand": "pnpm build",
    "frontendDist": "../dist",
    "devUrl": "http://localhost:5173"
  },
  "app": {
    "windows": [{ "label": "main", "title": "My App", "width": 1200, "height": 800 }],
    "security": { "csp": null }
  },
  "bundle": { "active": true, "targets": ["deb"], "icon": ["icons/icon.png"] }
}
```

- `build.devUrl` is where `tauri dev` loads the frontend from; `build.frontendDist` is the folder
  embedded by `tauri build`.
- `app.windows` declares the windows; each one has a `label` that capabilities refer to.
- `bundle.targets` chooses which installers are produced when `--bundles` is not given.

## Commands: calling Rust from the frontend

```rust
// src-tauri/src/main.rs
#[tauri::command]
fn greet(name: String) -> String {
    format!("Hello, {name}")
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

```ts
import { invoke } from "@tauri-apps/api/core";

const text = await invoke<string>("greet", { name: "Ada" });
```

- A function is callable from JavaScript only if it carries `#[tauri::command]` **and** is listed in
  `tauri::generate_handler![...]`. Both steps are required.
- A command may be `async` and may return `Result<T, String>`; the `Err` side rejects the promise.
- Events use `@tauri-apps/api/event` (`listen`, `emit`); window control uses `@tauri-apps/api/window`
  (`getCurrentWindow()`).

## Capabilities and permissions (Tauri 2)

In Tauri 2 the frontend can only call what a capability grants. A capability is a JSON file in
`src-tauri/capabilities/` that lists windows and permissions.

```json
{
  "identifier": "default",
  "description": "Core permissions for the main window",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "core:window:allow-start-dragging",
    "core:window:allow-minimize",
    "core:window:allow-close",
    "core:event:allow-listen",
    "core:event:allow-emit"
  ]
}
```

- `core:default` is the base set. Window actions such as dragging a custom title bar are not in it:
  add `core:window:allow-start-dragging` explicitly.
- `windows` takes window labels and accepts glob patterns such as `"session-*"`.
- `tauri permission ls` shows every permission the app can grant.
