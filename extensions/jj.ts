/**
 * Jujutsu (jj) integration for Pi:
 * - Shows live jj change ID, bookmark, and dirty file count in the status bar when inside a jj repo.
 * - Guards against accidental mutating `git` commands in colocated jj repos via `tool_call`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isToolCallEventType, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

const MUTATING_GIT_RE =
	/(?:^|[;&|]\s*)git\s+(?:-[^\s]+\s+)*(?:add|commit|checkout|switch|reset|rebase|merge|cherry-pick|stash|restore|pull|push|am|revert|branch\s+-[dDmM])\b/;

function findJjRoot(startDir: string): string | undefined {
	let dir = path.resolve(startDir);
	while (true) {
		if (fs.existsSync(path.join(dir, ".jj"))) return dir;
		const parent = path.dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

export default function (pi: ExtensionAPI) {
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

	pi.on("session_start", async (_event, ctx) => {
		await refreshStatus(ctx);
	});

	pi.on("turn_end", async (_event, ctx) => {
		await refreshStatus(ctx);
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
