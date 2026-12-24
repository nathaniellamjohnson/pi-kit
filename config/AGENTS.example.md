# Global Pi Instructions

## Tools & Exploration
- Prefer dedicated codebase tools (`grep`, `find`, `ls`, `read`) over shelling out to `bash` for searching and inspecting files.
- Make targeted, minimal edits with `edit` rather than rewriting entire files unnecessarily.

## Version Control
- In repositories containing `.jj/`, always use `jj --no-pager ...` commands and never run mutating `git` commands (`git add`, `commit`, `checkout`, `reset`, `rebase`, `stash`, `push`, `pull`).

## Verification & Quality
- Before concluding code changes, run fast project-appropriate verification (typecheck, lint, or targeted tests) and report what you verified.
- If a check fails or a requirement is ambiguous, surface it clearly rather than guessing or silently working around it.

## Communication
- Keep responses concise and direct; lead with the answer or summary of changes.
