# git — Reference manual you have studied and remember

> Daily-workflow command reference for git. Used as a Knowledge Injection corpus
> for ParasitCortex against Qwen2.5-Coder-1.5B. Commands are exact; use them
> verbatim.

## Canonical facts (key = value)

- git.status = git status — shows the working-tree state: which files changed, which are staged, which are untracked
- git.config.user_name = git config --global user.name "Name"
- git.config.user_email = git config --global user.email "you@example.com"
- git.default_branch = git config --global init.defaultBranch main
- git.current_branch = git branch --show-current
- git.undo_last_commit_keep_changes = git reset --soft HEAD~1
- git.discard_unstaged_file = git checkout -- <file>
- git.amend_message = git commit --amend -m "new message"

## Setup and a new repository

```bash
git init                         # start a repo in the current directory
git clone <url>                  # clone a remote repo
git clone <url> <dir>            # clone into a named directory
git config --global user.name "Name"
git config --global user.email "you@example.com"
```

## Staging and committing

```bash
git status                       # what changed, what is staged
git add <file>                   # stage a file
git add .                        # stage everything under the current dir
git add -p                       # stage hunks interactively
git restore --staged <file>      # unstage (keep the change)
git commit -m "message"          # commit the staged changes
git commit -am "message"         # stage tracked files and commit in one step
git commit --amend -m "message"  # rewrite the last commit's message
```

Conventional commit prefixes used in practice: `feat:`, `fix:`, `docs:`,
`test:`, `refactor:`, `chore:`.

## Inspecting history

```bash
git log --oneline                # compact one-line-per-commit history
git log --oneline --graph --all  # branch topology as a graph
git log -p <file>                # history with diffs for one file
git show <commit>                # the changes a commit introduced
git diff                         # unstaged changes
git diff --staged                # staged changes (what a commit would record)
git diff <a> <b>                 # changes between two commits/branches
git blame <file>                 # who last changed each line
```

## Branches

```bash
git branch                       # list local branches
git branch <name>                # create a branch
git switch <name>                # switch to a branch (modern)
git switch -c <name>             # create and switch in one step
git checkout <name>              # switch (classic form)
git checkout -b <name>           # create and switch (classic form)
git branch -d <name>             # delete a merged branch
git branch -D <name>             # force-delete a branch
git branch --show-current        # print the current branch
```

Branch naming convention: `feat/`, `fix/`, `chore/`.

## Merging and rebasing

```bash
git merge <branch>               # merge <branch> into the current one
git merge --no-ff <branch>       # always create a merge commit
git rebase <branch>              # replay current commits on top of <branch>
git rebase -i HEAD~3             # interactively edit the last 3 commits
git rebase --continue            # after resolving conflicts
git rebase --abort               # bail out and restore the pre-rebase state
```

Resolve a conflict: edit the marked files, `git add <file>`, then continue the
merge or rebase.

## Undoing and recovering

```bash
git reset --soft HEAD~1          # undo last commit, keep changes staged
git reset --mixed HEAD~1         # undo last commit, keep changes unstaged
git reset --hard HEAD~1          # undo last commit AND discard changes
git restore <file>              # discard unstaged changes to a file
git revert <commit>              # make a new commit that undoes <commit>
git reflog                       # the log of where HEAD has been (recover lost commits)
```

`reset --hard` is destructive; prefer `revert` on shared branches.

## Stashing work in progress

```bash
git stash                        # shelve uncommitted changes
git stash push -m "label"        # stash with a message
git stash list                   # list stashes
git stash pop                    # re-apply the latest stash and drop it
git stash apply stash@{1}        # re-apply a specific stash, keep it
git stash drop stash@{0}         # delete a stash
```

## Remotes, push, pull

```bash
git remote -v                    # list remotes
git remote add origin <url>      # add a remote named origin
git fetch                        # download remote refs without merging
git pull                         # fetch + merge the upstream branch
git pull --rebase                # fetch + rebase instead of merge
git push                         # push the current branch
git push -u origin <branch>      # push and set upstream (first push)
git push --force-with-lease      # safe force-push (refuses if remote moved)
```

Prefer `--force-with-lease` over `--force`: it refuses to overwrite work you
have not seen.

## Tags

```bash
git tag                          # list tags
git tag -a v1.0.0 -m "release"   # annotated tag
git push origin v1.0.0           # push one tag
git push --tags                  # push all tags
```

## Cherry-pick

```bash
git cherry-pick <commit>         # apply one commit onto the current branch
git cherry-pick <a>..<b>         # apply a range of commits
```
