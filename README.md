# pi-kit

Portable personal setup for the [Pi coding agent](https://pi.dev) (`@earendil-works/pi-coding-agent`).

## Included

### Extensions
- **`extensions/exit.ts`** — Registers `/exit` as an alias for `/quit`.
- **`extensions/free-pool.ts`** — Additive model discovery, health tracking, capability-tiered routing, and fast switching:
  - `/probe [provider] [--all] [--sync-scope]` — Probes authenticated models and caches health/latency in `~/.pi/agent/free-pool.json`.
  - `/switch` (`Alt+M`) — Health- and quality-sorted model switcher across all models (`★` strong, `◆` mid, `⚡` fast, `·` tiny, plus context window & latency).
  - `router/free` — Opt-in virtual model that routes by capability tier (`high` → strongest models like `gemini-4-hydrogen`, `medium` → strong/mid, `low`/`off` → fast non-tiny), checks session context fit before failing over, stays sticky on healthy turns, and auto-fails over on 429/402/billing errors.
  - `/pool [reset]` — Shows or resets the cached health summary.
- **`extensions/jj.ts`** — Jujutsu (`jj`) integration:
  - Live status bar indicator (`jj:<change_id> <bookmarks> *`).
  - `bash` guardrail blocking mutating `git` commands inside `.jj` repos.
  - Automatic pre-turn `jj` operation checkpoints + `/rewind [last]` to roll back edits via `jj op restore` (undoable with `jj undo`).
- **`extensions/plan.ts`** — Read-only Plan Mode:
  - `/plan <prompt>` — One-shot read-only plan turn (`read`, `grep`, `find`, `ls`); automatically restores full tools when the plan finishes.
  - `/plan` (or `/plan on` / `/plan off`) — Toggle persistent Plan Mode for multi-turn planning.

### Skills
- **`skills/jj/SKILL.md`** — Teaches Pi to use `jj --no-pager ...` workflows instead of mutating `git` commands in Jujutsu repositories.

### Config templates
- **`config/settings.example.json`** — Enables `defaultTools: ["+grep", "+find", "+ls"]` and `"externalEditor": "hx"` (`Ctrl+G` opens prompts in Helix).
- **`config/AGENTS.example.md`** — Global instructions template for `~/.pi/agent/AGENTS.md`.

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

Then merge `config/settings.example.json` into `~/.pi/agent/settings.json` and copy `config/AGENTS.example.md` to `~/.pi/agent/AGENTS.md` (and run `/reload` inside Pi).
