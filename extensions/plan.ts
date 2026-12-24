/**
 * Plan Mode extension for Pi (`/plan`).
 *
 * Supports two complementary UX flows:
 * - `/plan <prompt>` — One-shot plan turn: locks tools to read-only (`read`, `grep`, `find`, `ls`),
 *   submits `<prompt>` with a planning system prompt, and automatically restores full tools when
 *   the turn finishes.
 * - `/plan` (or `/plan on` / `/plan off`) — Persistent toggle for multi-turn planning sessions.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];
const BLOCKED_MUTATING_TOOLS = new Set(["edit", "write", "bash", "powershell"]);

const PLAN_SYSTEM_ADDENDUM = `

[PLAN MODE — READ-ONLY]
You are currently in Plan Mode. Do NOT edit files, write files, or run shell commands.
Explore the codebase using read-only tools (read, grep, find, ls) and deliver a clear, concise implementation plan:
1. Relevant files & current behavior
2. Proposed changes (file-by-file)
3. Key design decisions or trade-offs
4. Verification steps
`;

type PlanModeState = "off" | "persistent" | "oneshot";

export default function (pi: ExtensionAPI) {
	let mode: PlanModeState = "off";
	let savedTools: string[] | undefined;

	function enterPlanMode(nextMode: Exclude<PlanModeState, "off">, ctx: ExtensionContext): void {
		if (mode === "off") {
			savedTools = pi.getActiveTools();
		}
		const base = savedTools ?? pi.getActiveTools();
		// Keep any non-mutating tools currently active, ensuring core read-only tools are available.
		const safeExisting = base.filter((t) => !BLOCKED_MUTATING_TOOLS.has(t));
		const readOnlySet = Array.from(new Set([...READ_ONLY_TOOLS, ...safeExisting]));
		pi.setActiveTools(readOnlySet);
		mode = nextMode;
		ctx.ui.setStatus("plan", nextMode === "oneshot" ? "📋 PLAN (1-turn)" : "📋 PLAN");
	}

	function exitPlanMode(ctx: ExtensionContext): void {
		if (mode === "off") return;
		if (savedTools) {
			pi.setActiveTools(savedTools);
		}
		mode = "off";
		savedTools = undefined;
		ctx.ui.setStatus("plan", undefined);
	}

	pi.registerCommand("plan", {
		description: "Plan Mode: `/plan <prompt>` for a 1-turn read-only plan, or `/plan` to toggle persistent Plan Mode",
		handler: async (args, ctx) => {
			const trimmed = (args ?? "").trim();

			if (!trimmed) {
				if (mode === "off") {
					enterPlanMode("persistent", ctx);
					ctx.ui.notify("Plan Mode ON (read-only). Run `/plan` again to restore full tools.", "info");
				} else {
					exitPlanMode(ctx);
					ctx.ui.notify("Plan Mode OFF — full tools restored.", "info");
				}
				return;
			}

			const lower = trimmed.toLowerCase();
			if (lower === "off" || lower === "exit" || lower === "done") {
				if (mode === "off") {
					ctx.ui.notify("Plan Mode is already off.", "info");
				} else {
					exitPlanMode(ctx);
					ctx.ui.notify("Plan Mode OFF — full tools restored.", "info");
				}
				return;
			}

			if (lower === "on") {
				enterPlanMode("persistent", ctx);
				ctx.ui.notify("Plan Mode ON (read-only). Run `/plan off` to restore full tools.", "info");
				return;
			}

			// One-shot plan turn: lock to read-only for this turn, send prompt, auto-restore on agent_end.
			enterPlanMode("oneshot", ctx);
			pi.sendUserMessage(trimmed);
		},
	});

	pi.on("before_agent_start", async (event) => {
		if (mode === "off") return;
		return {
			systemPrompt: event.systemPrompt + PLAN_SYSTEM_ADDENDUM,
		};
	});

	// Defense-in-depth: block any mutating tool call while Plan Mode is active.
	pi.on("tool_call", async (event) => {
		if (mode === "off") return;
		if (BLOCKED_MUTATING_TOOLS.has(event.toolName)) {
			return {
				block: true,
				reason: "Plan Mode is active (read-only). Present your plan first without modifying files or running shell commands.",
			};
		}
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (mode === "oneshot") {
			exitPlanMode(ctx);
			ctx.ui.notify("One-shot plan complete — full tools restored.", "info");
		}
	});

	pi.on("session_start", async (_event, ctx) => {
		if (mode === "oneshot") {
			exitPlanMode(ctx);
		} else if (mode === "persistent") {
			ctx.ui.setStatus("plan", "📋 PLAN");
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (mode === "oneshot") {
			exitPlanMode(ctx);
		}
	});
}
