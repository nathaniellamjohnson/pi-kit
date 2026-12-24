/**
 * Project Auto-Verification Loop (`/verify` + `verify_project` tool).
 *
 * Works two ways:
 * 1. Model-driven: exposes a `verify_project` tool so the agent can run the repo's detected
 *    typecheck/lint/test commands after making edits without guessing scripts.
 * 2. User-driven:
 *    - `/verify` — runs detected checks now and reports pass/fail.
 *    - `/verify fix` — runs checks and, if any fail, feeds the failure output straight back
 *      into the agent to fix.
 *    - `/verify auto` — toggles automatic verification after any turn where files were edited.
 *    - `/verify list` — shows the detected verification commands for the current workspace.
 *
 * Optional per-project override: `.pi/verify.json` with `{ "commands": ["npm run typecheck", "npm test"] }`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isToolCallEventType, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

interface CheckCommand {
	label: string;
	cmd: string;
	args: string[];
}

interface CheckResult {
	label: string;
	ok: boolean;
	code: number;
	output: string;
	durationMs: number;
}

const MAX_OUTPUT_CHARS = 3_500;

function detectChecks(cwd: string): CheckCommand[] {
	// 1. Explicit per-project override: .pi/verify.json
	const customPath = path.join(cwd, ".pi", "verify.json");
	if (fs.existsSync(customPath)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(customPath, "utf8")) as { commands?: string[] };
			if (Array.isArray(parsed.commands) && parsed.commands.length > 0) {
				return parsed.commands.map((c) => ({ label: c, cmd: "sh", args: ["-lc", c] }));
			}
		} catch {
			// Fall through to auto-detection.
		}
	}

	const checks: CheckCommand[] = [];

	// 2. Node / TypeScript (package.json / tsconfig.json)
	const pkgPath = path.join(cwd, "package.json");
	if (fs.existsSync(pkgPath)) {
		try {
			const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
			const scripts = pkg.scripts ?? {};
			const runner = fs.existsSync(path.join(cwd, "pnpm-lock.yaml"))
				? "pnpm"
				: fs.existsSync(path.join(cwd, "bun.lockb")) || fs.existsSync(path.join(cwd, "bun.lock"))
					? "bun"
					: "npm";
			if (scripts.typecheck) checks.push({ label: `${runner} run typecheck`, cmd: runner, args: ["run", "typecheck"] });
			else if (scripts.check) checks.push({ label: `${runner} run check`, cmd: runner, args: ["run", "check"] });
			else if (fs.existsSync(path.join(cwd, "tsconfig.json"))) {
				checks.push({ label: "npx tsc --noEmit", cmd: "npx", args: ["--no-install", "tsc", "--noEmit"] });
			}
			if (scripts.lint) checks.push({ label: `${runner} run lint`, cmd: runner, args: ["run", "lint"] });
			if (scripts.test && !scripts.test.includes("no test specified")) {
				checks.push({ label: `${runner} test`, cmd: runner, args: ["test"] });
			}
		} catch {
			// Ignore unreadable package.json.
		}
	} else if (fs.existsSync(path.join(cwd, "tsconfig.json"))) {
		checks.push({ label: "npx tsc --noEmit", cmd: "npx", args: ["--no-install", "tsc", "--noEmit"] });
	}

	// 3. Rust (Cargo.toml)
	if (fs.existsSync(path.join(cwd, "Cargo.toml"))) {
		checks.push({ label: "cargo check --quiet", cmd: "cargo", args: ["check", "--quiet"] });
	}

	// 4. Go (go.mod)
	if (fs.existsSync(path.join(cwd, "go.mod"))) {
		checks.push({ label: "go test ./...", cmd: "go", args: ["test", "./..."] });
	}

	// 5. Python (pyproject.toml / pytest.ini)
	if (fs.existsSync(path.join(cwd, "pyproject.toml")) || fs.existsSync(path.join(cwd, "pytest.ini"))) {
		checks.push({ label: "pytest -q", cmd: "pytest", args: ["-q"] });
	}

	return checks;
}

export default function (pi: ExtensionAPI) {
	let autoVerify = false;
	let editedThisRun = false;

	async function runChecks(ctx: ExtensionContext, signal?: AbortSignal): Promise<{ checks: CheckCommand[]; results: CheckResult[] }> {
		const checks = detectChecks(ctx.cwd);
		const results: CheckResult[] = [];
		for (const check of checks) {
			const started = Date.now();
			const res = await pi.exec(check.cmd, check.args, { cwd: ctx.cwd, signal, timeout: 60_000 });
			const combined = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n");
			results.push({
				label: check.label,
				ok: res.code === 0,
				code: res.code,
				output: combined.slice(0, MAX_OUTPUT_CHARS),
				durationMs: Date.now() - started,
			});
			// Stop at first failure so feedback stays focused.
			if (res.code !== 0) break;
		}
		return { checks, results };
	}

	function formatResults(results: CheckResult[]): string {
		return results
			.map((r) => {
				const icon = r.ok ? "✓" : "✗";
				const header = `${icon} ${r.label} (${r.durationMs}ms, exit ${r.code})`;
				return r.ok || !r.output ? header : `${header}\n${r.output}`;
			})
			.join("\n\n");
	}

	// Track whether the agent modified files in this run (for `/verify auto`).
	pi.on("before_agent_start", async () => {
		editedThisRun = false;
	});

	pi.on("tool_call", async (event) => {
		if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) {
			editedThisRun = true;
		}
	});

	pi.on("agent_end", async (_event, ctx) => {
		if (!autoVerify || !editedThisRun) return;
		editedThisRun = false;
		const checks = detectChecks(ctx.cwd);
		if (checks.length === 0) return;

		ctx.ui.setStatus("verify", "⏳ verifying...");
		const { results } = await runChecks(ctx);
		const failed = results.find((r) => !r.ok);
		if (!failed) {
			ctx.ui.setStatus("verify", "✓ verify");
			ctx.ui.notify(`Auto-verify passed (${results.map((r) => r.label).join(", ")}).`, "info");
		} else {
			ctx.ui.setStatus("verify", "✗ verify failed");
			ctx.ui.notify(
				`Auto-verify FAILED on \`${failed.label}\`. Run \`/verify fix\` to send errors to the agent.`,
				"error",
			);
		}
	});

	// Model-callable tool so the agent can verify its own work directly.
	pi.registerTool({
		name: "verify_project",
		label: "Verify Project",
		description:
			"Auto-detect and run the current repository's verification commands (typecheck, lint, tests, or `.pi/verify.json`). Call this after making code changes to catch errors before finishing.",
		parameters: Type.Object({}),
		async execute(_toolCallId, _params, signal, onUpdate, ctx) {
			const checks = detectChecks(ctx.cwd);
			if (checks.length === 0) {
				return {
					content: [
						{
							type: "text",
							text: "No verification commands auto-detected (no package.json scripts, tsconfig.json, Cargo.toml, go.mod, pyproject.toml, or .pi/verify.json).",
						},
					],
					details: { detected: 0 },
				};
			}
			onUpdate?.({
				content: [{ type: "text", text: `Running ${checks.map((c) => c.label).join(" -> ")}...` }],
				details: { detected: checks.length },
			});
			const { results } = await runChecks(ctx, signal);
			const passed = results.every((r) => r.ok);
			return {
				content: [{ type: "text", text: formatResults(results) }],
				details: { passed, count: results.length },
			};
		},
	});

	// User-facing `/verify [fix | auto | list]` command.
	pi.registerCommand("verify", {
		description: "Run project checks (usage: /verify [fix | auto | list])",
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim().toLowerCase();

			if (arg === "auto") {
				autoVerify = !autoVerify;
				ctx.ui.setStatus("verify", autoVerify ? "✓ verify:auto" : undefined);
				ctx.ui.notify(
					`Auto-verify after edits is now ${autoVerify ? "ON" : "OFF"}.`,
					"info",
				);
				return;
			}

			const checks = detectChecks(ctx.cwd);
			if (checks.length === 0) {
				ctx.ui.notify(
					"No checks detected in this repo. Add `.pi/verify.json` with `{\"commands\": [\"...\"]}` to configure.",
					"warning",
				);
				return;
			}

			if (arg === "list") {
				ctx.ui.notify(`Detected checks: ${checks.map((c) => c.label).join(" -> ")}`, "info");
				return;
			}

			ctx.ui.notify(`Running: ${checks.map((c) => c.label).join(" -> ")}...`, "info");
			const { results } = await runChecks(ctx);
			const failed = results.find((r) => !r.ok);

			if (!failed) {
				ctx.ui.notify(`Verification passed: ${results.map((r) => `${r.label} (${r.durationMs}ms)`).join(", ")}`, "info");
				return;
			}

			const report = formatResults(results);
			if (arg === "fix") {
				pi.sendUserMessage(
					`Verification failed. Please fix the issue and re-run \`verify_project\`:\n\n\`\`\`\n${report}\n\`\`\``,
				);
			} else {
				ctx.ui.notify(
					`Verification failed on \`${failed.label}\`. Run \`/verify fix\` to feed the error to Pi:\n${failed.output.slice(0, 300)}`,
					"error",
				);
			}
		},
	});
}
