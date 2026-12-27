# github — Reference manual you have studied and remember

> Daily-workflow reference for the GitHub CLI (`gh`). Knowledge Injection corpus
> for ParasitCortex against Qwen2.5-Coder-1.5B. Commands are exact; use them
> verbatim.

## Canonical facts (key = value)

- github.auth = gh auth login
- github.clone = gh repo clone owner/name
- github.pr_create = gh pr create
- github.pr_checkout = gh pr checkout <number>
- github.pr_merge = gh pr merge --squash
- github.issue_create = gh issue create
- github.run_watch = gh run watch
- github.api = gh api <endpoint>

## Authentication and setup

```bash
gh auth login                    # interactive login (browser or token)
gh auth login --with-token < token.txt
gh auth status                   # show who you are logged in as
gh auth token                    # print the current token
gh config set editor "code --wait"
```

## Repositories

```bash
gh repo create my-app --public --source=. --push   # create from local dir
gh repo create owner/name --private
gh repo clone owner/name         # clone (no full URL needed)
gh repo fork owner/name --clone  # fork and clone
gh repo view --web               # open the repo in the browser
gh repo list owner               # list a user/org's repos
```

## Pull requests

```bash
gh pr create                     # interactive PR from the current branch
gh pr create --title "feat: x" --body "details" --base main
gh pr create --fill              # use commit messages for title/body
gh pr create --draft             # open as a draft
gh pr list                       # PRs in the current repo
gh pr status                     # PRs relevant to you
gh pr view 42                    # view PR #42
gh pr view --web                 # open in the browser
gh pr checkout 42                # check out the PR branch locally
gh pr diff 42                    # show the diff
gh pr review 42 --approve        # approve (or --request-changes, --comment)
gh pr merge 42 --squash --delete-branch   # squash-merge and clean up
gh pr merge --rebase             # rebase-merge
gh pr checks                     # CI status for the current PR
```

## Issues

```bash
gh issue create --title "bug: x" --body "repro steps" --label bug
gh issue list                    # open issues
gh issue list --label bug --state open
gh issue view 17                 # view issue #17
gh issue close 17
gh issue comment 17 --body "fixed in #42"
```

## GitHub Actions (workflows)

```bash
gh run list                      # recent workflow runs
gh run view <run-id>             # details of a run
gh run view --log                # print the logs
gh run watch                     # live-watch the latest run
gh run rerun <run-id>            # re-run a failed run
gh workflow list                 # workflows in the repo
gh workflow run deploy.yml       # trigger a workflow_dispatch
```

## Reviewing and updating a PR

```bash
gh pr comment 42 --body "nit: rename this"
gh pr edit 42 --title "fix: retry on 429" --add-label bug
gh pr edit 42 --add-reviewer alice --add-assignee bob
gh pr ready 42                   # flip a draft to ready for review
gh pr close 42                   # close without merging
gh pr reopen 42
```

`gh pr checks --watch` blocks until CI finishes — handy before merging.

## Releases and gists

```bash
gh release create v1.0.0 --notes "changelog"
gh release create v1.0.0 ./dist/*.zip   # attach build assets
gh release create v1.0.0 --generate-notes   # notes from merged PRs
gh release list
gh release download v1.0.0        # fetch the assets of a release
gh gist create file.txt --public
gh gist list
```

## Secrets and variables (Actions)

```bash
gh secret set NPM_TOKEN                 # prompts for the value (never echoed)
gh secret set NPM_TOKEN < token.txt     # read from a file
gh secret list                          # names only; values are write-only
gh secret delete NPM_TOKEN
gh variable set NODE_VERSION --body "22"   # non-secret config
gh variable list
```

Secrets are write-only: GitHub never gives the value back, not even to `gh`.

## Artifacts, caches, labels

```bash
gh run download <run-id>         # download a workflow run's artifacts
gh cache list                    # Actions caches in the repo
gh cache delete --all            # bust every cache (e.g. a poisoned one)
gh label list
gh label create bug --color d73a4a --description "Something is broken"
```

## Searching and browsing

```bash
gh search repos --language rust --stars ">1000"
gh search issues "panic" --repo owner/name --state open
gh search prs --author "@me" --state open
gh search code "fn main" --language rust
gh browse                        # open the current repo in the browser
gh browse src/main.rs            # open a file at the current branch
gh browse 42                     # open issue/PR #42
gh repo sync                     # pull upstream changes into your fork
gh status                        # your assigned issues/PRs across repos
```

## The API (for anything else)

```bash
gh api repos/{owner}/{repo}/issues      # raw REST call
gh api /user                            # the authenticated user
gh api -X POST repos/{owner}/{repo}/issues -f title="x" -f body="y"
gh api --paginate repos/{owner}/{repo}/stargazers   # follow every page
gh api graphql -f query='query { viewer { login } }'
```

`-f key=value` sends string fields; `-F key=value` reads typed/file values
(`-F body=@file.md` reads a file). `{owner}`/`{repo}` are auto-filled from the
current repository, so most `gh` commands run against the repo of the current
directory — pass `--repo owner/name` to target another one.

## Aliases and extensions

```bash
gh alias set prc 'pr create --fill'     # then: gh prc
gh alias list
gh extension install owner/gh-something
gh extension list
```
