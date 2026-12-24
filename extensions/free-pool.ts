/**
 * Free-tier discovery, health tracking, fast switching, and opt-in auto-failover.
 *
 * Strictly additive on top of Pi's default flow:
 * - Never overwrites defaultProvider/defaultModel or hides paid models from /model.
 * - /probe [provider | --all | --sync-scope] tests available models and caches health.
 * - /switch (and Alt+M) opens a health- & latency-sorted model switcher across all models.
 * - Registers an opt-in virtual model `router/free` that automatically fails over on
 *   429 / 402 / billing / quota errors when you choose to use it.
 * - /pool [reset] inspects or clears cached health (e.g. after upgrading to a paid plan).
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";

type HealthStatus = "ok" | "rate_limited" | "timeout" | "not_allowed" | "billing" | "error";

interface ModelHealth {
	status: HealthStatus;
	latencyMs?: number;
	checkedAt: number;
	cooldownUntil?: number;
	lastError?: string;
}

interface PoolCache {
	version: 1;
	updatedAt: number;
	models: Record<string, ModelHealth>;
}

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const CACHE_PATH = path.join(AGENT_DIR, "free-pool.json");
const SETTINGS_PATH = path.join(AGENT_DIR, "settings.json");

const RATE_LIMIT_COOLDOWN_MS = 90_000;
const ERROR_COOLDOWN_MS = 30_000;
const PROBE_TIMEOUT_MS = 12_000;
const PROBE_CONCURRENCY = 4;

function modelKey(provider: string, id: string): string {
	return `${provider}/${id}`;
}

function loadCache(): PoolCache {
	try {
		const raw = fs.readFileSync(CACHE_PATH, "utf8");
		const parsed = JSON.parse(raw) as PoolCache;
		if (parsed && parsed.version === 1 && typeof parsed.models === "object") {
			// Re-classify any legacy "error" entries when finer statuses are added.
			for (const entry of Object.values(parsed.models)) {
				if (entry.status === "error" && entry.lastError) {
					entry.status = classifyError(entry.lastError);
				}
			}
			return parsed;
		}
	} catch {
		// Cache doesn't exist yet or is invalid.
	}
	return { version: 1, updatedAt: 0, models: {} };
}

function saveCache(cache: PoolCache): void {
	cache.updatedAt = Date.now();
	fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
	fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2) + "\n", "utf8");
}

function classifyError(errorMessage: string | undefined): HealthStatus {
	const msg = (errorMessage ?? "").toLowerCase();
	if (
		msg.includes("probe timeout") ||
		msg.includes("request aborted") ||
		msg.includes("timed out") ||
		msg.includes("timeout")
	) {
		return "timeout";
	}
	if (
		/\b402\b/.test(msg) ||
		msg.includes("billing") ||
		msg.includes("credit") ||
		msg.includes("insufficient") ||
		msg.includes("payment") ||
		msg.includes("spend limit") ||
		msg.includes("quota exceeded") ||
		msg.includes("exceeded your current quota") ||
		msg.includes("balance") ||
		msg.includes("upgrade") ||
		msg.includes("paid plan") ||
		msg.includes("subscription")
	) {
		return "billing";
	}
	if (
		/\b403\b/.test(msg) ||
		/\b404\b/.test(msg) ||
		msg.includes("not available in your") ||
		msg.includes("no longer available") ||
		msg.includes("not supported by any provider") ||
		msg.includes("not allowed") ||
		msg.includes("permission denied") ||
		msg.includes("access denied") ||
		msg.includes("unauthorized") ||
		msg.includes("forbidden")
	) {
		return "not_allowed";
	}
	if (
		/\b429\b/.test(msg) ||
		/\b503\b/.test(msg) ||
		/\b529\b/.test(msg) ||
		msg.includes("rate limit") ||
		msg.includes("rate_limit") ||
		msg.includes("too many requests") ||
		msg.includes("overloaded") ||
		msg.includes("high demand") ||
		msg.includes("temporarily unavailable") ||
		msg.includes("requests per minute") ||
		msg.includes("tokens per minute")
	) {
		return "rate_limited";
	}
	return "error";
}

function isLikelyFree(model: Model<Api>): boolean {
	if (model.id.includes(":free") || model.id.toLowerCase().includes("-free")) return true;
	const cost = (model as { cost?: { input?: number; output?: number } }).cost;
	if (cost && cost.input === 0 && cost.output === 0) return true;
	return false;
}

function isKnownPaid(model: Model<Api>): boolean {
	if (isLikelyFree(model)) return false;
	const cost = (model as { cost?: { input?: number; output?: number } }).cost;
	return Boolean(cost && ((cost.input ?? 0) > 0 || (cost.output ?? 0) > 0));
}

function isCoolingDown(health: ModelHealth | undefined, now: number): boolean {
	return Boolean(health?.cooldownUntil && health.cooldownUntil > now);
}

function remainingCooldownSec(health: ModelHealth | undefined, now: number): number {
	if (!health?.cooldownUntil || health.cooldownUntil <= now) return 0;
	return Math.ceil((health.cooldownUntil - now) / 1000);
}

function getPhysicalModels(ctx: ExtensionContext): Model<Api>[] {
	return ctx.modelRegistry.getAvailable().filter((m) => m.provider !== "router");
}

function rankModels(models: Model<Api>[], cache: PoolCache): Model<Api>[] {
	const now = Date.now();
	const tier = (m: Model<Api>): number => {
		const h = cache.models[modelKey(m.provider, m.id)];
		if (!h) return isKnownPaid(m) ? 4 : 3;
		if (h.status === "ok" && !isCoolingDown(h, now)) return 0;
		if (h.status === "rate_limited" && !isCoolingDown(h, now)) return 1;
		if (h.status === "timeout") return 2;
		if (isCoolingDown(h, now)) return 5;
		if (h.status === "error") return 6;
		if (h.status === "not_allowed") return 7;
		return 8; // billing
	};
	return [...models].sort((a, b) => {
		const ta = tier(a);
		const tb = tier(b);
		if (ta !== tb) return ta - tb;
		const ha = cache.models[modelKey(a.provider, a.id)];
		const hb = cache.models[modelKey(b.provider, b.id)];
		if (ta === 0 && ha?.latencyMs != null && hb?.latencyMs != null) {
			return ha.latencyMs - hb.latencyMs;
		}
		return modelKey(a.provider, a.id).localeCompare(modelKey(b.provider, b.id));
	});
}

async function probeModel(model: Model<Api>, ctx: ExtensionContext): Promise<ModelHealth> {
	const started = Date.now();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(new Error("Probe timeout")), PROBE_TIMEOUT_MS);
	try {
		const stream = ctx.modelRegistry.streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Reply with ok", timestamp: started }],
			},
			{ maxTokens: 16, signal: controller.signal },
		);
		const result = await stream.result();
		const latencyMs = Date.now() - started;
		if (result.stopReason === "error" || result.stopReason === "aborted") {
			const errMsg = result.errorMessage || result.stopReason;
			const status = classifyError(errMsg);
			return {
				status,
				checkedAt: Date.now(),
				cooldownUntil:
					status === "rate_limited"
						? Date.now() + RATE_LIMIT_COOLDOWN_MS
						: status === "error" || status === "timeout"
							? Date.now() + ERROR_COOLDOWN_MS
							: undefined,
				lastError: errMsg.slice(0, 160),
			};
		}
		return {
			status: "ok",
			latencyMs,
			checkedAt: Date.now(),
		};
	} catch (err) {
		const errMsg = err instanceof Error ? err.message : String(err);
		const status = classifyError(errMsg);
		return {
			status,
			checkedAt: Date.now(),
			cooldownUntil:
				status === "rate_limited"
					? Date.now() + RATE_LIMIT_COOLDOWN_MS
					: status === "error" || status === "timeout"
						? Date.now() + ERROR_COOLDOWN_MS
						: undefined,
			lastError: errMsg.slice(0, 160),
		};
	} finally {
		clearTimeout(timer);
	}
}

function syncEnabledModelsToSettings(workingKeys: string[]): void {
	let settings: Record<string, unknown> = {};
	try {
		settings = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8")) as Record<string, unknown>;
	} catch {
		// Start fresh if unreadable.
	}
	settings.enabledModels = ["router/free", ...workingKeys];
	fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + "\n", "utf8");
}

export default function (pi: ExtensionAPI) {
	const cache = loadCache();

	// Passive health learning from normal Pi turns (never interferes with default flow).
	pi.on("message_end", async (event) => {
		const msg = event.message as {
			role?: string;
			provider?: string;
			model?: string;
			stopReason?: string;
			errorMessage?: string;
		};
		if (msg?.role !== "assistant" || !msg.provider || !msg.model || msg.provider === "router") return;
		const key = modelKey(msg.provider, msg.model);
		const now = Date.now();
		if (msg.stopReason === "stop" || msg.stopReason === "toolUse" || msg.stopReason === "length") {
			const prev = cache.models[key];
			cache.models[key] = {
				status: "ok",
				latencyMs: prev?.latencyMs,
				checkedAt: now,
			};
			saveCache(cache);
		} else if (msg.stopReason === "error" && msg.errorMessage) {
			const status = classifyError(msg.errorMessage);
			cache.models[key] = {
				status,
				checkedAt: now,
				cooldownUntil:
					status === "rate_limited"
						? now + RATE_LIMIT_COOLDOWN_MS
						: status === "error"
							? now + ERROR_COOLDOWN_MS
							: undefined,
				lastError: msg.errorMessage.slice(0, 160),
			};
			saveCache(cache);
		}
	});

	// Opt-in virtual model: select `router/free` whenever you want auto-failover.
	pi.registerVirtualModel({
		provider: "router",
		id: "free",
		name: "Free Pool (Auto-Failover)",
		thinkingLevels: ["off", "low", "medium", "high"],
		route(request: ModelRouteRequest, ctx: ExtensionContext): ModelRoute {
			const available = getPhysicalModels(ctx);
			if (available.length === 0) {
				throw new Error("No authenticated models available. Run /login first.");
			}

			const now = Date.now();

			// Record failure on retry and route around the failed model.
			let excludeKey: string | undefined;
			if (request.reason === "retry" && request.failed) {
				const failedModel = request.failed.model;
				excludeKey = modelKey(failedModel.provider, failedModel.id);
				const status = classifyError(request.failed.message.errorMessage);
				cache.models[excludeKey] = {
					status,
					checkedAt: now,
					cooldownUntil:
						status === "rate_limited"
							? now + RATE_LIMIT_COOLDOWN_MS
							: status === "error"
								? now + ERROR_COOLDOWN_MS
								: undefined,
					lastError: (request.failed.message.errorMessage ?? "request failed").slice(0, 160),
				};
				saveCache(cache);
			}

			// Stay sticky on tool continuations to preserve prompt cache.
			if (request.reason === "continuation" && request.previous) {
				return {
					model: request.previous.model,
					thinkingLevel: request.previous.thinkingLevel ?? request.thinkingLevel,
				};
			}

			// Stay sticky on previous model if it's still healthy and not the one that just failed.
			if (request.reason === "user" && request.previous) {
				const prevKey = modelKey(request.previous.model.provider, request.previous.model.id);
				const prevHealth = cache.models[prevKey];
				const stillAvailable = available.some((m) => modelKey(m.provider, m.id) === prevKey);
				if (stillAvailable && prevKey !== excludeKey && prevHealth?.status === "ok" && !isCoolingDown(prevHealth, now)) {
					return {
						model: request.previous.model,
						thinkingLevel: request.thinkingLevel,
					};
				}
			}

			const ranked = rankModels(
				available.filter((m) => modelKey(m.provider, m.id) !== excludeKey),
				cache,
			);
			const chosen = ranked[0] ?? available[0];
			return { model: chosen, thinkingLevel: request.thinkingLevel };
		},
	});

	// Fast health-sorted model switcher (works with all models: free, paid, or router/free).
	async function openSwitcher(ctx: ExtensionContext): Promise<void> {
		Object.assign(cache, loadCache());
		const now = Date.now();
		const physical = rankModels(getPhysicalModels(ctx), cache);
		const routerModel = ctx.modelRegistry.find("router", "free");

		const entries: Array<{ label: string; model: Model<Api> }> = [];
		if (routerModel) {
			const okCount = physical.filter((m) => cache.models[modelKey(m.provider, m.id)]?.status === "ok").length;
			entries.push({
				label: `⚡ router/free  (auto-failover · ${okCount} verified)`,
				model: routerModel,
			});
		}

		for (const m of physical) {
			const key = modelKey(m.provider, m.id);
			const h = cache.models[key];
			const active = ctx.model && ctx.model.provider === m.provider && ctx.model.id === m.id ? " *" : "";
			let badge = isKnownPaid(m) ? "$ paid (unprobed)" : "○ unprobed";
			if (h?.status === "ok") {
				badge = h.latencyMs != null ? `✓ ${h.latencyMs}ms` : "✓ ok";
			} else if (h?.status === "rate_limited") {
				const left = remainingCooldownSec(h, now);
				badge = left > 0 ? `⏳ 429 (${left}s)` : "⏳ 429 (ready)";
			} else if (h?.status === "timeout") {
				badge = "⏱ timeout";
			} else if (h?.status === "not_allowed") {
				badge = "⊘ not allowed";
			} else if (h?.status === "billing") {
				badge = "$ billing/quota";
			} else if (h?.status === "error") {
				badge = "✗ error";
			}
			entries.push({
				label: `${badge.padEnd(19)} ${key}${active}`,
				model: m,
			});
		}

		if (entries.length === 0) {
			ctx.ui.notify("No available models. Run /login first.", "warning");
			return;
		}

		const picked = await ctx.ui.select(
			"Switch model (verified fastest first)",
			entries.map((e) => e.label),
		);
		if (!picked) return;

		const match = entries.find((e) => e.label === picked);
		if (!match) return;

		const ok = await pi.setModel(match.model);
		if (ok) {
			ctx.ui.notify(`Switched to ${modelKey(match.model.provider, match.model.id)}`, "info");
		} else {
			ctx.ui.notify(`Could not switch to ${modelKey(match.model.provider, match.model.id)}`, "error");
		}
	}

	pi.registerCommand("switch", {
		description: "Fast health-sorted model switcher (Alt+M)",
		handler: async (_args, ctx) => {
			await openSwitcher(ctx);
		},
	});

	pi.registerShortcut("alt+m", {
		description: "Open health-sorted model switcher",
		handler: async (ctx) => {
			await openSwitcher(ctx);
		},
	});

	// /probe [provider] [--all] [--sync-scope]
	pi.registerCommand("probe", {
		description: "Probe logged-in models to discover which ones work (usage: /probe [provider] [--all] [--sync-scope])",
		handler: async (args, ctx) => {
			const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
			const probeAll = tokens.includes("--all");
			const syncScope = tokens.includes("--sync-scope");
			const providerFilter = tokens.find((t) => !t.startsWith("--"));

			let candidates = getPhysicalModels(ctx);
			if (providerFilter) {
				candidates = candidates.filter((m) => m.provider === providerFilter);
			}

			// Avoid probing hundreds of paid OpenRouter models unless --all is passed.
			if (!probeAll) {
				candidates = candidates.filter((m) => {
					if (m.provider === "openrouter") return isLikelyFree(m);
					return true;
				});
			}

			if (candidates.length === 0) {
				ctx.ui.notify(
					providerFilter
						? `No candidate models found for provider "${providerFilter}". Try /probe ${providerFilter} --all.`
						: "No candidate models found. Run /login first.",
					"warning",
				);
				return;
			}

			ctx.ui.notify(`Probing ${candidates.length} models (concurrency ${PROBE_CONCURRENCY})...`, "info");

			let completed = 0;
			let okCount = 0;
			let billingCount = 0;
			let notAllowedCount = 0;
			let rateLimitedCount = 0;
			let timeoutCount = 0;
			let errorCount = 0;

			let cursor = 0;
			const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, candidates.length) }, async () => {
				while (cursor < candidates.length) {
					const idx = cursor++;
					const model = candidates[idx];
					const health = await probeModel(model, ctx);
					cache.models[modelKey(model.provider, model.id)] = health;
					completed++;
					if (health.status === "ok") okCount++;
					else if (health.status === "billing") billingCount++;
					else if (health.status === "not_allowed") notAllowedCount++;
					else if (health.status === "rate_limited") rateLimitedCount++;
					else if (health.status === "timeout") timeoutCount++;
					else errorCount++;

					ctx.ui.setStatus("free-pool", `probe ${completed}/${candidates.length} (✓${okCount})`);
				}
			});

			await Promise.all(workers);
			saveCache(cache);
			ctx.ui.setStatus("free-pool", undefined);

			const workingKeys = rankModels(getPhysicalModels(ctx), cache)
				.filter((m) => cache.models[modelKey(m.provider, m.id)]?.status === "ok")
				.map((m) => modelKey(m.provider, m.id));

			const summary = `✓${okCount} ok · ⏳${rateLimitedCount} 429 · ⏱${timeoutCount} timeout · ⊘${notAllowedCount} not allowed · $${billingCount} billing · ✗${errorCount} err`;
			if (syncScope && workingKeys.length > 0) {
				syncEnabledModelsToSettings(workingKeys);
				ctx.ui.notify(
					`Probe done: ${summary}. Synced ${workingKeys.length} models to enabledModels (run /reload).`,
					"info",
				);
			} else {
				const top = workingKeys.slice(0, 3).join(", ") || "none";
				ctx.ui.notify(
					`Probe done: ${summary}. Fastest: ${top}. Use /switch (Alt+M) or router/free.`,
					okCount > 0 ? "info" : "warning",
				);
			}
		},
	});

	// /pool [reset]
	pi.registerCommand("pool", {
		description: "Show cached model health summary, or '/pool reset' to clear cache",
		handler: async (args, ctx) => {
			if ((args ?? "").trim() === "reset") {
				cache.models = {};
				saveCache(cache);
				ctx.ui.notify("Cleared free-pool health cache.", "info");
				return;
			}
			Object.assign(cache, loadCache());
			const all = getPhysicalModels(ctx);
			const entries = Object.entries(cache.models);
			if (entries.length === 0) {
				ctx.ui.notify("No probed models yet. Run /probe to discover what works.", "info");
				return;
			}
			const counts: Record<HealthStatus, number> = {
				ok: 0,
				rate_limited: 0,
				timeout: 0,
				not_allowed: 0,
				billing: 0,
				error: 0,
			};
			for (const [, h] of entries) counts[h.status]++;
			const unprobed = all.filter((m) => !cache.models[modelKey(m.provider, m.id)]).length;
			ctx.ui.notify(
				`Pool (${entries.length} probed, ${unprobed} unprobed): ✓${counts.ok} ok · ⏳${counts.rate_limited} 429 · ⏱${counts.timeout} timeout · ⊘${counts.not_allowed} not allowed · $${counts.billing} billing · ✗${counts.error} err`,
				"info",
			);
		},
	});
}
