/**
 * Safety guardrails for `bash` (and `powershell`) tool calls.
 *
 * Intercepts high-risk shell commands via `tool_call` and asks for explicit confirmation
 * with `ctx.ui.confirm(...)`, giving Claude-Code-style permission prompts without slowing
 * down normal commands.
 *
 * Use `/safety [on|off]` to toggle prompts in the current session.
 */

import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface RiskRule {
	label: string;
	pattern: RegExp;
}

const RISK_RULES: RiskRule[] = [
	{
		label: "Recursive/forced file deletion",
		pattern: /(?:^|[;&|]\s*)rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+|--(?:recursive|force)\b)/,
	},
	{
		label: "Destructive find -delete",
		pattern: /\bfind\b[^\n;|&]*\s-delete\b/,
	},
	{
		label: "Piped remote script execution",
		pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|fish|python3?|node)\b/,
	},
	{
		label: "Privilege escalation (sudo)",
		pattern: /(?:^|[;&|]\s*)sudo\s+/,
	},
	{
		label: "Access to sensitive credentials or keys",
		pattern:
			/(?:~\/|\$HOME\/|\/Users\/[^/\s]+\/|\/home\/[^/\s]+\/)(?:\.ssh\b|\.aws\b|\.gnupg\b|\.pi\/agent\/auth\.json\b|\.netrc\b)|(?:^|[\s/'"])(?:\.env(?!\.example|\.sample|\.template)\b|id_rsa\b|id_ed25519\b)/,
	},
	{
		label: "Force-push or destructive Git history command",
		pattern: /\bgit\s+(?:push\b[^\n;|&]*(?:--force\b|--force-with-lease\b|-f\b)|reset\s+--hard\b|clean\s+-[a-zA-Z]*f)/,
	},
	{
		label: "Raw disk or device write",
		pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|diskutil\s+erase)/,
	},
];

function matchRisk(command: string): string | undefined {
	for (const rule of RISK_RULES) {
		if (rule.pattern.test(command)) return rule.label;
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let enabled = true;

	pi.registerCommand("safety", {
		description: "Toggle bash safety confirmation prompts (usage: /safety [on|off])",
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim().toLowerCase();
			if (arg === "on") enabled = true;
			else if (arg === "off") enabled = false;
			else enabled = !enabled;
			ctx.ui.setStatus("safety", enabled ? undefined : "⚠ safety:off");
			ctx.ui.notify(`Bash safety guardrails ${enabled ? "ON" : "OFF"}.`, enabled ? "info" : "warning");
		},
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!enabled) return;
		if (!isToolCallEventType("bash", event)) return;

		const command = (event.input.command ?? "").trim();
		if (!command) return;

		const reason = matchRisk(command);
		if (!reason) return;

		const preview = command.length > 220 ? `${command.slice(0, 220)}...` : command;
		const allowed = await ctx.ui.confirm(
			`Confirm risky command (${reason})`,
			`Allow this bash command?\n\n${preview}`,
		);
		if (!allowed) {
			return {
				block: true,
				reason: `Blocked by user via safety guardrail (${reason}). Ask the user or choose a safer approach.`,
			};
		}
	});
}
