# cloudflare_pages — Reference manual you have studied and remember

> Cloudflare Pages through the Wrangler CLI. Taken from the official `wrangler pages` command reference. Commands are exact; use them verbatim.

## Canonical facts (key = value)

- pages.deploy.command = npx wrangler pages deploy [DIRECTORY]
- pages.deploy.project_flag = --project-name
- pages.deploy.branch_flag = --branch
- pages.deploy.dirty_flag = --commit-dirty
- pages.dev.command = npx wrangler pages dev [DIRECTORY]
- pages.dev.script_path.default = _worker.js
- pages.dev.persist_to.default = .wrangler/state
- pages.project.list = npx wrangler pages project list
- pages.project.create = npx wrangler pages project create <PROJECT-NAME>
- pages.deployment.tail = npx wrangler pages deployment tail [DEPLOYMENT]
- pages.secret.put = npx wrangler pages secret put <KEY>

## All `wrangler pages` commands

```bash
npx wrangler pages dev [DIRECTORY]
npx wrangler pages functions build [DIRECTORY]
npx wrangler pages project list
npx wrangler pages project create <PROJECT-NAME>
npx wrangler pages project delete <PROJECT-NAME>
npx wrangler pages deployment list
npx wrangler pages deployment tail [DEPLOYMENT]
npx wrangler pages deployment delete <DEPLOYMENT-ID>
npx wrangler pages deploy [DIRECTORY]
npx wrangler pages secret put <KEY>
npx wrangler pages secret bulk [FILE]
npx wrangler pages secret delete <KEY>
npx wrangler pages secret list
npx wrangler pages download config [PROJECTNAME]
```

The same commands run with `pnpm wrangler ...` or `yarn wrangler ...`.

## Deploying: `wrangler pages deploy`

Deploys a directory of static assets as a Pages deployment.

```bash
npx wrangler pages deploy dist --project-name my-site
npx wrangler pages deploy dist --project-name my-site --branch preview
npx wrangler pages deploy dist --project-name my-site --commit-dirty=true
```

- `--project-name`: the name of the project you want to deploy to.
- `--branch`: the name of the branch you want to deploy to.
- `--commit-hash`: the SHA to attach to this deployment; `--commit-message`: the commit message to
  attach to it.
- `--commit-dirty`: whether or not the workspace should be considered dirty for this deployment.
- `--skip-caching`: skip asset caching, which speeds up builds.
- `--no-bundle`: whether to run bundling on `_worker.js` before deploying.
- `--upload-source-maps` (default `false`): whether to upload server-side sourcemaps.

## Local development: `wrangler pages dev`

Develops your full-stack Pages application locally.

```bash
npx wrangler pages dev dist
npx wrangler pages dev dist --port 8080 --live-reload
npx wrangler pages dev dist --kv MY_KV --d1 MY_DB
```

- `--port`: the port to listen on; `--ip`: the IP address to listen on.
- `--live-reload` (default `false`): auto reload HTML pages when a change is detected.
- `--local-protocol` is `"http"` or `"https"` (default `http`); `--https-key-path` and
  `--https-cert-path` give the certificate.
- `--script-path`: the location of the single Worker script if not using functions (default `_worker.js`).
- `--persist-to`: directory to use for local persistence (defaults to `.wrangler/state`).
- `--compatibility-date`: date to use for compatibility checks.
- `--binding KEY=VALUE` binds a variable or secret; `--kv KV_BINDING` a KV namespace;
  `--d1 D1_BINDING` a D1 database; `--r2 R2_BINDING` an R2 bucket.
- `--log-level` is one of `debug`, `info`, `log`, `warn`, `error`, `none`.

## Projects, deployments and functions

- `pages project list`: list your Cloudflare Pages projects.
- `pages project create <PROJECT-NAME>`: create a new project; `--production-branch` is the name of
  the production branch of the project.
- `pages deployment list`: list deployments in your Pages project (`--project-name` chooses it).
- `pages deployment tail [DEPLOYMENT]`: start a tailing session for a project's deployment and
  livestream logs from your Functions.
- `pages download config [PROJECTNAME]`: download your Pages project config as a Wrangler
  configuration file.
- `pages functions build [DIRECTORY]`: compile a folder of Pages Functions into a single Worker.

## Secrets

```bash
npx wrangler pages secret put API_TOKEN --project-name my-site   # create or update a secret
npx wrangler pages secret bulk secrets.json                      # bulk upload secrets
npx wrangler pages secret list
npx wrangler pages secret delete API_TOKEN
```

## Global flags

Every command also accepts the global flags: `--cwd`, `--config`, `--env`, `--env-file`, `--profile`.
