---
name: jj
description: Work with Jujutsu (jj) version control repositories. Use whenever the workspace contains a .jj directory or the user asks to inspect history, diffs, commits/changes, bookmarks, or push changes in a jj repo.
---

# Jujutsu (`jj`) Workflow

This repository uses Jujutsu (`jj`). Always use `jj` instead of mutating `git` commands, even in colocated repos (`.jj` + `.git`).

## Core Rules
- **Never run mutating `git` commands** (`git add`, `git commit`, `git checkout`, `git switch`, `git reset`, `git rebase`, `git merge`, `git stash`, `git restore`, `git pull`, `git push`). They conflict with `jj`'s working-copy tracking.
- **Always pass `--no-pager`** (or `-m` for descriptions) so commands never hang waiting for an interactive pager or editor.
- Remember that `jj` automatically snapshots the working copy (`@`) on every `jj` command—there is no staging area.

## Common Commands
- Inspect state: `jj --no-pager status` and `jj --no-pager diff`
- View history: `jj --no-pager log -n 10`
- Describe current change: `jj describe -m "your message"`
- Start a new change on top of current: `jj new` (or `jj new -m "next task"`)
- Squash working copy into parent: `jj squash`
- Move/set a bookmark: `jj bookmark set <name> -r @-`
- Fetch / push with Git remote: `jj git fetch`, `jj git push --bookmark <name>`
- Undo the last `jj` operation: `jj undo`
