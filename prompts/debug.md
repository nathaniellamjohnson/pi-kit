---
description: Systematically diagnose a bug or failing command
argument-hint: "<symptom or failing command>"
---
Investigate and diagnose: $@

Follow this workflow:
1. Reproduce or locate the exact failure site using read-only tools (`grep`, `find`, `read`) and minimal verification commands.
2. Identify the root cause (not just the symptom) with exact file paths and line numbers.
3. Propose the minimal fix and explain how to verify it.
4. Apply the fix and run `verify_project` (or the reproduction command) to confirm it passes.
