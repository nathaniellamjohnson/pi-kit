/**
 * Live Task / Checklist Widget (`todo_write` tool + `/tasks` command).
 *
 * Gives the model a structured `todo_write` tool and renders a compact live checklist
 * widget above the editor via `ctx.ui.setWidget(...)` so multi-step work stays visible
 * across turns.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type TaskStatus = "pending" | "in_progress" | "done" | "blocked";

interface TaskItem {
	id: string;
	title: string;
	status: TaskStatus;
}

const STATUS_ICON: Record<TaskStatus, string> = {
	done: "✓",
	in_progress: "▸",
	pending: "○",
	blocked: "✗",
};

export default function (pi: ExtensionAPI) {
	let tasks: TaskItem[] = [];

	function renderWidget(ctx: ExtensionContext): void {
		if (tasks.length === 0) {
			ctx.ui.setWidget("tasks", undefined);
			return;
		}
		const doneCount = tasks.filter((t) => t.status === "done").length;
		const lines = [`Tasks (${doneCount}/${tasks.length}):`];
		for (const t of tasks) {
			lines.push(`  ${STATUS_ICON[t.status]} ${t.title}`);
		}
		ctx.ui.setWidget("tasks", lines);
	}

	pi.registerTool({
		name: "todo_write",
		label: "Update Task Checklist",
		description:
			"Create or replace the live task checklist shown to the user above the prompt. Use this for multi-step tasks (3+ steps) and update statuses as you progress (`pending`, `in_progress`, `done`, `blocked`). Pass an empty list to clear.",
		parameters: Type.Object({
			tasks: Type.Array(
				Type.Object({
					id: Type.String({ description: "Short stable task ID (e.g. '1', 'auth-fix')." }),
					title: Type.String({ description: "Concise imperative task title." }),
					status: Type.Union([
						Type.Literal("pending"),
						Type.Literal("in_progress"),
						Type.Literal("done"),
						Type.Literal("blocked"),
					]),
				}),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			tasks = params.tasks.map((t) => ({
				id: t.id,
				title: t.title,
				status: t.status,
			}));
			renderWidget(ctx);
			const doneCount = tasks.filter((t) => t.status === "done").length;
			return {
				content: [
					{
						type: "text",
						text:
							tasks.length === 0
								? "Task checklist cleared."
								: `Checklist updated (${doneCount}/${tasks.length} done).`,
					},
				],
				details: { total: tasks.length, done: doneCount },
			};
		},
	});

	pi.registerCommand("tasks", {
		description: "Show or clear the live task checklist (usage: /tasks [clear])",
		handler: async (args, ctx) => {
			if ((args ?? "").trim().toLowerCase() === "clear") {
				tasks = [];
				renderWidget(ctx);
				ctx.ui.notify("Cleared task checklist.", "info");
				return;
			}
			if (tasks.length === 0) {
				ctx.ui.notify("No active tasks.", "info");
				return;
			}
			const summary = tasks.map((t) => `${STATUS_ICON[t.status]} ${t.title}`).join(" | ");
			ctx.ui.notify(summary, "info");
		},
	});

	pi.on("session_start", async (event, ctx) => {
		if (event.reason === "new") tasks = [];
		renderWidget(ctx);
	});
}
