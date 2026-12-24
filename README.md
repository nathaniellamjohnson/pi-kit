# pi-kit

Portable personal harness for the [Pi coding agent](https://pi.dev) (`@earendil-works/pi-coding-agent`).

## Included

### Extensions
- **`extensions/exit.ts`** — Registers `/exit` as an alias for `/quit`.
- **`extensions/free-pool.ts`** — Additive model discovery, health tracking, capability-tiered routing, and fast switching:
  - `/probe [provider] [--all] [--sync-scope]` — Probes authenticated models and caches health/latency in `~/.pi/agent/free-pool.json`.
  - `/switch` (`Alt+M`) — Health- and quality-sorted model switcher (`★` strong, `◆` mid, `⚡` fast, `·` tiny, plus context window & latency).
  - `router/free` — Opt-in virtual model routing by capability tier (`high` → strongest, `medium` → strong/mid, `low`/`off` → fast non-tiny), filtering by session context fit, staying sticky on healthy turns, and auto-failing over on 429/402/billing errors.
  - `/pool [reset]` — Shows or resets the cached health summary.
- **`extensions/jj.ts`** — Jujutsu (`jj`) integration:
  - Live status bar indicator (`jj:<change_id> <bookmarks> *`).
  - `bash` guardrail blocking mutating `git` commands inside `.jj` repos.
  - Automatic pre-turn `jj` operation checkpoints + `/rewind [last]` to roll back edits via `jj op restore` (undoable with `jj undo`).
- **`extensions/plan.ts`** — Read-only Plan Mode:
  - `/plan <prompt>` — One-shot read-only plan turn (`read`, `grep`, `find`, `ls`); auto-restores full tools on completion.
  - `/plan` (or `/plan on` / `/plan off`) — Toggle persistent Plan Mode for multi-turn planning.
- **`extensions/safety.ts`** — `bash` safety guardrails (`tool_call` + `ctx.ui.confirm`) for destructive deletes (`rm -rf`), piped remote scripts (`curl | sh`), `sudo`, sensitive files (`~/.ssh`, `.env`, `auth.json`), and force-pushes. Toggle with `/safety [on|off]`.
- **`extensions/subagent.ts`** — Read-only `delegate` tool spawning an isolated `pi --mode json --no-session --tools read,grep,find,ls` worker (default: `router/free:low`) with recursion guard (`PI_SUBAGENT=1`).
- **`extensions/verify.ts`** — Auto-verification loop (`verify_project` tool + `/verify [fix | auto | list]`): auto-detects Node/TS, Rust, Go, Python checks (or `.pi/verify.json`).
- **`extensions/tasks.ts`** — Live task checklist widget (`todo_write` tool + `/tasks [clear]`) rendered above the editor via `ctx.ui.setWidget(...)`.
- **`extensions/hx.ts`** — Helix side-by-side helper (`/hx <file[:line]>`, `/hx reload`, `/hx auto-reload`) for `tmux` / `zellij`.

### Prompt Templates
- **`prompts/review.md`** — `/review [focus]`
- **`prompts/commit.md`** — `/commit [extra context]`
- **`prompts/debug.md`** — `/debug <symptom or failing command>`

### Skills
- **`skills/jj/SKILL.md`** — Teaches Pi to use `jj --no-pager ...` workflows instead of mutating `git` commands in Jujutsu repositories.

### Config Templates
- **`config/settings.example.json`** — Enables `defaultTools: ["+grep", "+find", "+ls"]` and `"externalEditor": "hx"` (`Ctrl+G`).
- **`config/AGENTS.example.md`** — Global instructions template for `~/.pi/agent/AGENTS.md`.
- **`config/mcp.example.json`** — MCP starter pack (`fetch`, `context7`, `playwright`, plus optional `chrome-devtools`) for `~/.pi/agent/mcp.json`.

## Install

On a new machine:

```bash
pi install git:github.com/nathaniellamjohnson/pi-kit
```

Update later:

```bash
pi update --extensions
```

For local development (loads directly without copying):

```bash
pi install /path/to/pi-kit
```

Then copy/merge `config/settings.example.json`, `config/AGENTS.example.md`, and `config/mcp.example.json` into `~/.pi/agent/` and run `/reload` inside Pi.
