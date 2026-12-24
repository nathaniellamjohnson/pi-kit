---
description: Describe and snapshot the current change (jj or git)
argument-hint: "[extra context]"
---
Inspect the current uncommitted changes (use `jj --no-pager status` and `jj --no-pager diff` if `.jj/` exists, otherwise `git status` and `git diff --staged`).
Write a concise, clear commit message following Conventional Commits style${1:+ incorporating this context: $1}.
If this is a `jj` repo, run `jj describe -m "<message>"` (and do not push unless asked). If it is a plain `git` repo, propose the `git commit` command or run it if changes are already staged.
