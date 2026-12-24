---
description: Review current workspace changes (jj or git diff)
argument-hint: "[focus]"
---
Inspect the current workspace changes (use `jj --no-pager diff` if `.jj/` exists, otherwise `git diff`).
Review the changes with a focus on ${1:-correctness, edge cases, security, and maintainability}.
Report findings grouped by severity (blocking, non-blocking, nits) with exact file paths and line numbers, and skip praising unchanged code.
