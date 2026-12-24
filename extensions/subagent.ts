/**
 * Lightweight read-only Subagent tool (`delegate`).
 *
 * Spawns an isolated `pi --mode json --no-session --tools read,grep,find,ls` worker on a fast
 * model (default: `router/free` at `low` thinking) to explore large parts of a repo or review
 * diffs without polluting the main session's context window.
 *
 * Sets `PI_SUBAGENT=1` on child processes so subagents cannot recursively spawn subagents.
 */

import { spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const SUBAGENT_TIMEOUT_MS = 90_000;

interface ContentBlock {
	type?: string;
	text?: string;
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as ContentBlock[])
		.filter((b) => b && b.type === "text" && typeof b.text === "string")
		.map((b) => b.text!)
		.join("\n")
		.trim();
}

export default function (pi: ExtensionAPI) {
	// Never register `delegate` inside a subagent process (prevents recursion).
	if (process.env.PI_SUBAGENT === "1") return;

	pi.registerTool({
		name: "delegate",
		label: "Delegate Read-Only Subagent",
		description:
			"Run an isolated read-only Pi subagent (`read`, `grep`, `find`, `ls`) on a fast model to explore a codebase, search across many files, or review a diff, returning a concise summary so the main context stays clean.",
		parameters: Type.Object({
			task: Type.String({
				description: "Clear, self-contained research or review task for the subagent, including what to return.",
			}),
			model: Type.Optional(
				Type.String({
					description: "Optional model pattern (defaults to `router/free`).",
				}),
			),
			thinking: Type.Optional(
				Type.Union([Type.Literal("off"), Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")], {
					description: "Thinking level for the subagent (defaults to `low`).",
				}),
			),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const model = params.model?.trim() || "router/free";
			const thinking = params.thinking || "low";
			const prompt = [
				"You are a focused read-only research subagent. Do NOT suggest edits you didn't verify.",
				"Explore using `read`, `grep`, `find`, and `ls`, then return a concise, factual summary with exact file paths and line numbers.",
				"",
				`Task: ${params.task}`,
			].join("\n");

			onUpdate?.({
				content: [{ type: "text", text: `Spawning subagent (${model}:${thinking})...` }],
				details: { model, thinking },
			});

			return await new Promise((resolve) => {
				const args = [
					"--mode",
					"json",
					"--no-session",
					"--tools",
					"read,grep,find,ls",
					"--model",
					model,
					"--thinking",
					thinking,
					prompt,
				];

				const child = spawn("pi", args, {
					cwd: ctx.cwd,
					env: { ...process.env, PI_SUBAGENT: "1" },
					stdio: ["ignore", "pipe", "pipe"],
				});

				let stdoutBuf = "";
				let stderrText = "";
				let lastAssistantText = "";
				let usedModel = model;
				let toolCalls = 0;
				let settled = false;

				const finish = (text: string, isError = false) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
					resolve({
						content: [{ type: "text", text }],
						details: { model: usedModel, toolCalls, isError },
					});
				};

				const killChild = () => {
					try {
						child.kill("SIGTERM");
					} catch {
						// Ignore if already exited.
					}
				};

				const onAbort = () => {
					killChild();
					finish("Subagent aborted.", true);
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				const timer = setTimeout(() => {
					killChild();
					finish(
						lastAssistantText
							? `${lastAssistantText}\n\n[Subagent timed out after ${SUBAGENT_TIMEOUT_MS / 1000}s]`
							: `Subagent timed out after ${SUBAGENT_TIMEOUT_MS / 1000}s.`,
						true,
					);
				}, SUBAGENT_TIMEOUT_MS);

				child.stdout.setEncoding("utf8");
				child.stdout.on("data", (chunk: string) => {
					stdoutBuf += chunk;
					let nlIdx: number;
					while ((nlIdx = stdoutBuf.indexOf("\n")) !== -1) {
						const line = stdoutBuf.slice(0, nlIdx).replace(/\r$/, "");
						stdoutBuf = stdoutBuf.slice(nlIdx + 1);
						if (!line) continue;
						try {
							const ev = JSON.parse(line) as {
								type?: string;
								toolName?: string;
								message?: { role?: string; provider?: string; model?: string; content?: unknown; stopReason?: string; errorMessage?: string };
							};
							if (ev.type === "tool_execution_start" && ev.toolName) {
								toolCalls++;
								onUpdate?.({
									content: [{ type: "text", text: `Subagent (${usedModel}) running ${ev.toolName} (#${toolCalls})...` }],
									details: { model: usedModel, toolCalls },
								});
							} else if (ev.type === "message_end" && ev.message?.role === "assistant") {
								if (ev.message.provider && ev.message.model) {
									usedModel = `${ev.message.provider}/${ev.message.model}`;
								}
								const text = extractText(ev.message.content);
								if (text) lastAssistantText = text;
								else if (ev.message.stopReason === "error" && ev.message.errorMessage) {
									lastAssistantText = `Subagent error: ${ev.message.errorMessage}`;
								}
							}
						} catch {
							// Ignore non-JSON lines.
						}
					}
				});

				child.stderr.setEncoding("utf8");
				child.stderr.on("data", (chunk: string) => {
					if (stderrText.length < 2000) stderrText += chunk;
				});

				child.on("error", (err) => {
					finish(`Failed to start subagent: ${err.message}`, true);
				});

				child.on("close", (code) => {
					if (lastAssistantText) {
						finish(`[subagent · ${usedModel} · ${toolCalls} tool calls]\n\n${lastAssistantText}`, code !== 0 && !lastAssistantText);
					} else {
						const errInfo = stderrText.trim().slice(0, 400) || `exit code ${code}`;
						finish(`Subagent returned no output (${errInfo}).`, true);
					}
				});
			});
		},
	});
}
