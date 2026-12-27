# woodpecker — Reference manual you have studied and remember

> Woodpecker CI workflow files. Taken from the official Woodpecker documentation (workflow syntax and secrets). Keys are exact; use them verbatim.

## Canonical facts (key = value)

- woodpecker.workflow.file = .woodpecker.yaml
- woodpecker.workflow.dir = .woodpecker/*.yaml
- woodpecker.workflow.root_key = steps
- woodpecker.step.keys = name, image, commands, environment, when, depends_on
- woodpecker.step.failure.values = ignore, cancel, fail
- woodpecker.step.failure.default = fail
- woodpecker.secret.syntax = from_secret
- woodpecker.secret.cli = woodpecker-cli repo secret add
- woodpecker.secret.pull_requests.default = not exposed
- woodpecker.steps.order = serial, in the order defined
- woodpecker.skip_clone = skip_clone: true
- woodpecker.workspace.base.default = /woodpecker

## Where workflows live

Workflow files are `.woodpecker.yaml`, or several files matching `.woodpecker/*.yaml`. Woodpecker
supports multiple workflows for a repository; they run independently from each other.

## A minimal workflow

```yaml
steps:
  - name: backend
    image: golang
    commands:
      - go build
      - go test
  - name: frontend
    image: node
    commands:
      - npm install
      - npm run test
      - npm run build
```

- The steps are executed serially in the order in which they are defined.
- `image` is the container image the step runs in.
- The commands of a step are executed serially, as if you entered them into your local shell.

## Top-level keys

`steps`, `when`, `services`, `workspace`, `matrix`, `labels`, `variables`, `clone`, `skip_clone`,
`depends_on`, `concurrency`.

- `services`: Woodpecker can provide service containers, for example to run databases or caches.
- `matrix`: Woodpecker executes a separate build task for each combination in the matrix.
- `depends_on` (top level) lists the workflows this one waits for.
- `skip_clone: true` skips the `clone` step when it is not needed.
- `labels` select the agent that executes the workflow.
- `workspace`: the default base is `/woodpecker`, and the path is extended with the repository URL.

```yaml
depends_on:
  - check-a
  - name: check-b
    optional: true

services:
  - name: database
    image: mysql
```

## Step keys

`name`, `image`, `pull`, `commands`, `entrypoint`, `environment`, `failure`, `when`, `depends_on`,
`volumes`, `detach`, `directory`, `backend_options`. Plugins take their options under `settings`.

- `failure: ignore` lets the workflow continue when the step fails; `failure: cancel` cancels the
  full pipeline once the step fails; `failure: fail` is the default behaviour.
- `detach` runs the step in the background until the workflow finishes.
- `directory` sets a subdirectory of the repository, or an absolute path inside the container.
- `pull: true` upgrades the image; by default Woodpecker does not automatically upgrade container images.

## Conditions: `when`

```yaml
when:
  - branch: [main, develop]     # branch conditions are not applied to tags
  - event: tag
  - path: 'src/*'               # only for push and pull_request events
  - status: [success, failure]  # the only accepted values
  - event: cron
    cron: sync_*                # name of the cron job
  - evaluate: 'CI_COMMIT_AUTHOR == "woodpecker-ci"'
  - event: tag
    ref: refs/tags/v*
  - platform: linux/amd64
```

Events accepted in `when.event`: `push`, `pull_request`, `pull_request_closed`,
`pull_request_metadata`, `tag`, `release`, `deployment`, `cron`, `manual`.

## Secrets

A secret is never written in the file. It is referenced with `from_secret`, either as an
environment variable or as a plugin setting:

```yaml
steps:
  - name: deploy
    image: registry/repo/image:tag
    commands:
      - echo "The secret is $TOKEN_ENV"
    environment:
      TOKEN_ENV:
        from_secret: secret_token
```

```yaml
steps:
  - name: publish
    image: registry/repo/image:tag
    settings:
      TOKEN:
        from_secret: secret_token
```

- Secrets are configured in the UI or with the CLI:

```bash
woodpecker-cli repo secret add \
  --repository octocat/hello-world \
  --name aws_access_key_id \
  --value <value>
```

- By default, secrets are not exposed to pull requests. That changes only if the secret is created
  with the `pull_request` event type enabled; be careful when doing it.
- A secret can be restricted to a list of plugins; if enabled, it is not available to any other
  plugin. An image without a tag in that list allows all tags.
