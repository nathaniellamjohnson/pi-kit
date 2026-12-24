/**
 * Jujutsu (jj) integration for Pi:
 * - Shows live jj change ID, bookmark, and dirty marker in the status bar when inside a jj repo.
 * - Guards against accidental mutating `git` commands in colocated jj repos via `tool_call`.
 * - Records a `jj` operation checkpoint before each agent turn and provides `/rewind` to
 *   cleanly roll back edits with `jj op restore`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isToolCallEventType, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const MUTATING_GIT_RE =
	/(?:^|[;&|]\s*)git\s+(?:-[^\s]+\s+)*(?:add|commit|checkout|switch|reset|rebase|merge|cherry-pick|stash|restore|pull|push|am|revert|branch\s+-[dDmM])\b/;

const MAX_CHECKPOINTS = 25;

interface JjCheckpoint {
	opId: string;
	timestamp: number;
	label: string;
}

function findJjRoot(startDir: string): string | undefined {
	let dir = path.resolve(startDir);
	while (true) {
		if (fs.existsSync(path.join(dir, ".jj"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

function formatTime(ts: number): string {
	const d = new Date(ts);
	return d.toTimeString().slice(0, 8);
}

export default function (pi: ExtensionAPI) {
	const checkpoints: JjCheckpoint[] = [];

	async function refreshStatus(ctx: ExtensionContext): Promise<void> {
		if (!findJjRoot(ctx.cwd)) {
			ctx.ui.setStatus("jj", undefined);
			return;
		}
		try {
			const res = await pi.exec(
				"jj",
				[
					"--no-pager",
					"log",
					"-r",
					"@",
					"--no-graph",
					"-T",
					'change_id.shortest(8) ++ if(bookmarks, " " ++ bookmarks.join(","), "") ++ if(empty, "", " *")',
				],
				{ cwd: ctx.cwd },
			);
			const text = res.stdout.trim();
			ctx.ui.setStatus("jj", res.code === 0 && text ? `jj:${text}` : undefined);
		} catch {
			ctx.ui.setStatus("jj", undefined);
		}
	}

	async function getCurrentOpId(cwd: string): Promise<string | undefined> {
		try {
			const res = await pi.exec("jj", ["--no-pager", "op", "log", "--no-graph", "-n", "1", "-T", "id.short(12)"], {
				cwd,
			});
			const opId = res.stdout.trim();
			return res.code === 0 && opId ? opId : undefined;
		} catch {
			return undefined;
		}
	}

	async function getRecentOps(cwd: string): Promise<Array<{ opId: string; label: string }>> {
		try {
			const res = await pi.exec(
				"jj",
				["--no-pager", "op", "log", "--no-graph", "-n", "12", "-T", 'id.short(12) ++ "\t" ++ description.first_line() ++ "\n"'],
				{ cwd },
			);
			if (res.code !== 0) return [];
			return res.stdout
				.split("\n")
				.map((line) => line.trim())
				.filter(Boolean)
				.map((line) => {
					const [opId, ...rest] = line.split("\t");
					return { opId: opId.trim(), label: rest.join(" ").trim() || "(jj op)" };
				});
		} catch {
			return [];
		}
	}

	pi.on("session_start", async (event, ctx) => {
		if (event.reason === "new") checkpoints.length = 0;
		await refreshStatus(ctx);
	});

	// Record a pre-turn jj operation checkpoint before the agent starts editing.
	pi.on("before_agent_start", async (event, ctx) => {
		if (!findJjRoot(ctx.cwd)) return;
		const opId = await getCurrentOpId(ctx.cwd);
		if (!opId) return;
		const rawPrompt = event.messageType === "user" ? event.prompt : "(agent turn)";
		const label = rawPrompt.replace(/\s+/g, " ").trim().slice(0, 60) || "(turn)";
		checkpoints.unshift({ opId, timestamp: Date.now(), label });
		if (checkpoints.length > MAX_CHECKPOINTS) checkpoints.length = MAX_CHECKPOINTS;
	});

	pi.on("turn_end", async (_event, ctx) => {
		await refreshStatus(ctx);
	});

	// /rewind [last] — restore workspace to a pre-turn jj operation checkpoint.
	pi.registerCommand("rewind", {
		description: "Rewind workspace to a pre-turn jj checkpoint (usage: /rewind [last])",
		handler: async (args, ctx) => {
			if (!findJjRoot(ctx.cwd)) {
				ctx.ui.notify("Not inside a Jujutsu (.jj) repository.", "warning");
				return;
			}

			const arg = (args ?? "").trim().toLowerCase();
			let target: { opId: string; summary: string } | undefined;

			if (arg === "last" || arg === "1") {
				if (checkpoints.length > 0) {
					const cp = checkpoints[0];
					target = { opId: cp.opId, summary: `${cp.opId} · before "${cp.label}"` };
				} else {
					const ops = await getRecentOps(ctx.cwd);
					if (ops.length >= 2) {
						target = { opId: ops[1].opId, summary: `${ops[1].opId} · ${ops[1].label}` };
					}
				}
				if (!target) {
					ctx.ui.notify("No previous jj checkpoint found to rewind to.", "warning");
					return;
				}
			} else {
				const items: Array<{ label: string; opId: string; summary: string }> = [];
				for (const cp of checkpoints) {
					items.push({
						label: `↺ ${formatTime(cp.timestamp)}  ${cp.opId}  before: "${cp.label}"`,
						opId: cp.opId,
						summary: `${cp.opId} · before "${cp.label}"`,
					});
				}
				// Also include recent raw jj ops as fallback (e.g. after restarting Pi).
				const seen = new Set(items.map((i) => i.opId));
				const recentOps = await getRecentOps(ctx.cwd);
				for (const op of recentOps) {
					if (seen.has(op.opId)) continue;
					items.push({
						label: `○ jj op     ${op.opId}  ${op.label}`,
						opId: op.opId,
						summary: `${op.opId} · ${op.label}`,
					});
				}

				if (items.length === 0) {
					ctx.ui.notify("No jj operations found.", "warning");
					return;
				}

				const picked = await ctx.ui.select(
					"Rewind workspace to jj operation (undoable with `jj undo`)",
					items.map((i) => i.label),
				);
				if (!picked) return;
				const match = items.find((i) => i.label === picked);
				if (!match) return;
				target = { opId: match.opId, summary: match.summary };
			}

			const ok = await ctx.ui.confirm("Rewind jj workspace?", `Run \`jj op restore ${target.opId}\` (${target.summary})?`);
			if (!ok) return;

			const res = await pi.exec("jj", ["--no-pager", "op", "restore", target.opId], { cwd: ctx.cwd });
			if (res.code === 0) {
				await refreshStatus(ctx);
				ctx.ui.notify(`Rewound workspace to ${target.opId}. (Run \`jj undo\` to revert this rewind.)`, "info");
			} else {
				ctx.ui.notify(`jj op restore failed: ${(res.stderr || res.stdout).trim().slice(0, 160)}`, "error");
			}
		},
	});

	// Prevent the LLM from running mutating git commands inside a jj repository.
	pi.on("tool_call", async (event, ctx) => {
		if (!isToolCallEventType("bash", event)) return;
		if (!findJjRoot(ctx.cwd)) return;
		const cmd = event.input.command ?? "";
		if (MUTATING_GIT_RE.test(cmd)) {
			return {
				block: true,
				reason:
					"This is a Jujutsu (jj) repository. Do not run mutating git commands; use `jj` equivalents instead (see the jj skill).",
			};
		}
	});
}
