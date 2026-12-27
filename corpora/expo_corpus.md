# expo — Reference manual you have studied and remember

> Expo CLI for React Native apps. Verified against `expo 57` (`npx expo --help`). Commands are exact; use them verbatim.

## Canonical facts (key = value)

- expo.cli = npx expo
- expo.start.command = npx expo start
- expo.start.port.default = 8081
- expo.start.host.default = lan
- expo.start.clear_cache = npx expo start --clear
- expo.start.tunnel = npx expo start --tunnel
- expo.install.command = npx expo install <package>
- expo.install.check = npx expo install --check
- expo.install.fix = npx expo install --fix
- expo.prebuild.command = npx expo prebuild
- expo.run.android = npx expo run:android
- expo.export.command = npx expo export
- expo.export.output_dir.default = dist
- expo.config.file = app.json
- expo.config.show = npx expo config
- expo.router.dir = app
- expo.router.root_layout = app/_layout.tsx

## Commands

`npx expo <command>`: `start`, `export`, `run:ios`, `run:android`, `prebuild`, `install`,
`customize`, `config`, `serve`, `login`, `logout`, `whoami`, `register`.

## Development server: `npx expo start`

```bash
npx expo start                 # start Metro and show the QR code
npx expo start --android       # open on a connected Android device
npx expo start --ios           # open in an iOS simulator
npx expo start --web           # open in a web browser
npx expo start --clear         # clear the bundler cache first (short form: -c)
npx expo start --tunnel        # reach the dev server from another network
npx expo start --localhost     # serve only on localhost
npx expo start --port 8090
npx expo start --dev-client    # launch in a custom native app (development build)
npx expo start --go            # launch in Expo Go
```

- The dev server port defaults to `8081` (`-p, --port`; it does not apply to web or tunnel).
- The hosting type defaults to `lan` (`-m, --host`); `--tunnel`, `--lan` and `--localhost` are the
  same as `--host tunnel`, `--host lan` and `--host localhost`.
- `--no-dev` bundles in production mode; `--minify` minifies the JavaScript.
- `--offline` skips network requests. `--https` is deprecated in favor of `--tunnel`.
- When a change does not show up, or after touching `metro.config.js` or Babel config, restart with
  `--clear`.

## Installing packages: `npx expo install`

```bash
npx expo install expo-camera        # installs the version that matches the project's SDK
npx expo install --check            # list installed packages that need an update
npx expo install --fix              # update invalid package versions automatically
npx expo install --dev some-tool    # save as devDependencies
```

- Use `npx expo install` instead of `npm install` for Expo and React Native libraries: it picks the
  version compatible with the installed Expo SDK.
- It uses the package manager of the lockfile: npm with `package-lock.json`, Yarn with `yarn.lock`,
  pnpm with `pnpm-lock.yaml`, bun with `bun.lock`. Force one with `--npm`, `--yarn`, `--pnpm`, `--bun`.

## Native projects: `prebuild` and `run`

```bash
npx expo prebuild                        # create the native ios/ and android/ project files
npx expo prebuild --platform android     # only one platform (android, ios, all; default all)
npx expo prebuild --no-install           # skip installing npm packages and CocoaPods
npx expo prebuild --no-clean             # apply changes to the existing native folders
npx expo run:android                     # build and run the native Android app
npx expo run:android --variant release   # build variant; default is debug
npx expo run:android --device            # choose the device
npx expo run:ios
```

- `prebuild` generates the native folders from `app.json` and the config plugins; by default it
  recreates them, so manual edits inside `android/` or `ios/` are lost unless `--no-clean` is used.
- `run:android` accepts `--no-build-cache` (clear the native build cache), `--no-install`,
  `--no-bundler` (do not start the bundler), `--binary <path>` (install an existing .apk or .aab)
  and `-p, --port` (default `8081`).

## Exporting: `npx expo export`

```bash
npx expo export                      # static files for every platform into dist/
npx expo export --platform web       # android, ios, web or all (default all)
npx expo export --output-dir build
npx expo export --source-maps
npx expo serve                       # host the exported production build locally
```

- The output directory defaults to `dist`.
- `--no-minify` prevents minifying; `--no-bytecode` prevents generating Hermes bytecode; `--clear`
  clears the bundler cache.

## Configuration

- The app configuration lives in `app.json` under the `expo` key: `name`, `slug`, `version`,
  `orientation`, `icon`, `scheme`, `userInterfaceStyle`, `ios`, `android`, `web`, `plugins`.
- `npx expo config` prints the evaluated configuration. `--json` outputs JSON, `--full` includes all
  project config data, and `--type` takes `public`, `prebuild` or `introspect`.
- `npx expo customize` generates static project files such as `metro.config.js` so they can be edited.

## Expo Router

- With `expo-router`, routes are files inside the `app/` directory.
- `app/_layout.tsx` is the root layout that wraps every screen; `app/index.tsx` is the `/` route.
- A folder is a path segment: `app/chat/index.tsx` is the `/chat` route.
- The `scheme` in `app.json` is the custom URI protocol used for deep links.

## Typical `package.json` scripts

```json
{
  "scripts": {
    "start": "expo start",
    "android": "expo start --android",
    "ios": "expo start --ios",
    "web": "expo start --web"
  }
}
```
