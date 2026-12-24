# pi-kit

Portable personal setup for the [Pi coding agent](https://pi.dev) (`@earendil-works/pi-coding-agent`).

## Included

### Extensions
- **`extensions/exit.ts`** — Registers `/exit` as an alias for `/quit`.
- **`extensions/free-pool.ts`** — Additive model discovery, health tracking, fast switching, and opt-in auto-failover:
  - `/probe [provider] [--all] [--sync-scope]` — Probes authenticated models and caches health/latency in `~/.pi/agent/free-pool.json`.
  - `/switch` (`Alt+M`) — Health- and latency-sorted model switcher across all models (verified, rate-limited, timed out, unprobed, paid, not allowed, billing).
  - `router/free` — Opt-in virtual model that stays sticky on healthy models and automatically fails over on 429/402/billing errors.
  - `/pool [reset]` — Shows or resets the cached health summary.
- **`extensions/jj.ts`** — Jujutsu (`jj`) status bar indicator (`jj:<change_id> <bookmarks> *`) and a `bash` guardrail that blocks mutating `git` commands inside `.jj` repos.

### Skills
- **`skills/jj/SKILL.md`** — Teaches Pi to use `jj --no-pager ...` workflows instead of mutating `git` commands in Jujutsu repositories.

### Config templates
- **`config/settings.example.json`** — Sets `"externalEditor": "hx"` so `Ctrl+G` opens prompts in Helix.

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

Then merge `config/settings.example.json` into `~/.pi/agent/settings.json` (and run `/reload` inside Pi).
