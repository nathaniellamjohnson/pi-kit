/**
 * Helix (`hx`) side-by-side integration for Pi (`/hx`).
 *
 * Works inside `tmux` or `zellij`:
 * - `/hx <file[:line]>` — Opens a file (optionally at `:line`) in an adjacent Helix pane,
 *   or splits a new pane running `hx` if none is open yet.
 * - `/hx reload` — Sends `:reload-all` to an adjacent `tmux` Helix pane so buffers pick up
 *   edits Pi made on disk (since Helix does not auto-reload files on disk changes).
 * - `/hx auto-reload` — Toggles opt-in automatic `:reload-all` in an adjacent `tmux` Helix
 *   pane after turns where Pi edited files.
 */

import * as path from "node:path";
import { isToolCallEventType, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

function shellQuote(arg: string): string {
	return `'${arg.replace(/'/g, "'\\''")}'`;
}

export default function (pi: ExtensionAPI) {
	let autoReload = false;
	let editedThisRun = false;

	async function findTmuxHxPane(): Promise<string | undefined> {
		if (!process.env.TMUX) return undefined;
		const res = await pi.exec("tmux", ["list-panes", "-F", "#{pane_id}\t#{pane_current_command}"]);
		if (res.code !== 0) return undefined;
		for (const line of res.stdout.split("\n")) {
			const [paneId, cmd] = line.trim().split("\t");
			if (paneId && (cmd === "hx" || cmd === "helix")) {
				return paneId;
			}
		}
		return undefined;
	}

	async function reloadTmuxHx(paneId: string): Promise<boolean> {
		const res = await pi.exec("tmux", ["send-keys", "-t", paneId, "Escape", ":reload-all", "Enter"]);
		return res.code === 0;
	}

	async function openInHx(target: string, ctx: ExtensionContext): Promise<void> {
		const resolved = target.includes(":")
			? (() => {
					const lastColon = target.lastIndexOf(":");
					const maybeLine = target.slice(lastColon + 1);
					if (/^\d+$/.test(maybeLine)) {
						return `${path.resolve(ctx.cwd, target.slice(0, lastColon))}:${maybeLine}`;
					}
					return path.resolve(ctx.cwd, target);
				})()
			: path.resolve(ctx.cwd, target);

		if (process.env.TMUX) {
			const hxPane = await findTmuxHxPane();
			if (hxPane) {
				const res = await pi.exec("tmux", ["send-keys", "-t", hxPane, "Escape", `:open ${resolved}`, "Enter"]);
				if (res.code === 0) {
					ctx.ui.notify(`Opened ${target} in Helix pane ${hxPane}.`, "info");
				} else {
					ctx.ui.notify(`Failed to send :open to Helix pane: ${res.stderr.trim()}`, "error");
				}
				return;
			}
			const res = await pi.exec("tmux", ["split-window", "-h", "-c", ctx.cwd, `hx ${shellQuote(resolved)}`]);
			if (res.code === 0) {
				ctx.ui.notify(`Opened ${target} in new tmux Helix pane.`, "info");
			} else {
				ctx.ui.notify(`tmux split-window failed: ${res.stderr.trim()}`, "error");
			}
			return;
		}

		if (process.env.ZELLIJ) {
			const res = await pi.exec("zellij", ["run", "--direction", "right", "--cwd", ctx.cwd, "--", "hx", resolved]);
			if (res.code === 0) {
				ctx.ui.notify(`Opened ${target} in new Zellij Helix pane.`, "info");
			} else {
				ctx.ui.notify(`zellij run failed: ${res.stderr.trim()}`, "error");
			}
			return;
		}

		ctx.ui.notify(
			`No tmux/zellij session detected. Run Pi inside tmux or zellij for side-by-side splits, or open manually: hx ${resolved}`,
			"warning",
		);
	}

	pi.on("before_agent_start", async () => {
		editedThisRun = false;
	});

	pi.on("tool_call", async (event) => {
		if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) {
			editedThisRun = true;
		}
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (!autoReload || !editedThisRun) return;
		editedThisRun = false;
		const hxPane = await findTmuxHxPane();
		if (!hxPane) return;
		const ok = await reloadTmuxHx(hxPane);
		if (ok) ctx.ui.setStatus("hx", "hx:reloaded");
	});

	pi.registerCommand("hx", {
		description: "Open a file in an adjacent Helix pane or reload buffers (usage: /hx <file[:line]> | reload | auto-reload)",
		handler: async (args, ctx) => {
			const trimmed = (args ?? "").trim();
			if (!trimmed) {
				ctx.ui.notify("Usage: /hx <file[:line]> | /hx reload | /hx auto-reload", "info");
				return;
			}

			if (trimmed === "reload") {
				const hxPane = await findTmuxHxPane();
				if (!hxPane) {
					ctx.ui.notify(
						"No adjacent Helix pane found in tmux. (Inside Helix, run `:reload-all` or bind a shortcut to `:reload-all`.)",
						"warning",
					);
					return;
				}
				const ok = await reloadTmuxHx(hxPane);
				ctx.ui.notify(ok ? `Sent :reload-all to Helix pane ${hxPane}.` : "Failed to reload Helix pane.", ok ? "info" : "error");
				return;
			}

			if (trimmed === "auto-reload") {
				autoReload = !autoReload;
				ctx.ui.setStatus("hx", autoReload ? "hx:auto-reload" : undefined);
				ctx.ui.notify(
					`Helix auto-reload after Pi edits is ${autoReload ? "ON (tmux only; :reload-all refreshes clean buffers)" : "OFF"}.`,
					"info",
				);
				return;
			}

			await openInHx(trimmed, ctx);
		},
	});
}
