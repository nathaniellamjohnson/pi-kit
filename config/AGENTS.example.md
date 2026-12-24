# Global Pi Instructions

## Tools & Exploration
- Prefer dedicated codebase tools (`grep`, `find`, `ls`, `read`) over shelling out to `bash` for searching and inspecting files.
- For broad codebase exploration or diff reviews across many files, use the `delegate` subagent tool so the main context stays clean.
- For multi-step tasks (3+ steps), maintain a visible checklist with `todo_write`.
- Make targeted, minimal edits with `edit` rather than rewriting entire files unnecessarily.

## Version Control
- In repositories containing `.jj/`, always use `jj --no-pager ...` commands and never run mutating `git` commands (`git add`, `commit`, `checkout`, `reset`, `rebase`, `stash`, `push`, `pull`).

## Verification & Quality
- Before concluding code changes, call `verify_project` (or run project-appropriate typecheck/lint/tests) and report what you verified.
- If a check fails or a requirement is ambiguous, surface it clearly rather than guessing or silently working around it.

## Communication
- Keep responses concise and direct; lead with the answer or summary of changes.
